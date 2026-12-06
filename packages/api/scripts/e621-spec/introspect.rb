require "bundler/setup"
require "json"
require "prism"
require "set"
require "tmpdir"
require "active_support/all"
require "action_controller/railtie"
require "doorkeeper"
require "doorkeeper/openid_connect"

ROOT = ARGV.fetch(0)
WARNINGS = []

class Introspection < Rails::Application
  config.root = ROOT
  config.eager_load = false
  config.secret_key_base = "introspection"
  config.logger = Logger.new(nil)
end

def load_tree(path)
  load File.join(ROOT, path)
end

def draw_routes
  stubs = Dir.mktmpdir
  %w[sidekiq/web sidekiq_unique_jobs/web sidekiq/cron/web].each do |feature|
    FileUtils.mkdir_p(File.dirname(File.join(stubs, feature)))
    File.write(File.join(stubs, "#{feature}.rb"), "")
  end
  $LOAD_PATH.unshift(stubs)
  Object.const_set(:Sidekiq, Module.new).const_set(:Web, ->(_env) { [404, {}, []] })

  load_tree("config/initializers/inflections.rb")
  load_tree("config/initializers/core_extensions.rb")
  load_tree("config/danbooru_default_config.rb")
  load_tree("docker/danbooru_local_config.rb")
  load_tree("app/logical/admin_route_constraint.rb")
  Doorkeeper::Rails::Routes.install!
  Doorkeeper::OpenidConnect::Rails::Routes.install!
  load_tree("config/initializers/doorkeeper.rb")
  load_tree("config/initializers/doorkeeper_openid_connect.rb")
  load_tree("config/routes.rb")

  Rails.application.routes.routes.filter_map do |route|
    controller = route.defaults[:controller]
    action = route.defaults[:action]
    next if controller.nil? || action.nil?

    { verb: route.verb, path: route.path.spec.to_s, controller: controller, action: action }
  end
end

Definition = Struct.new(:name, :namespace, :superclass, :node)

DEFINITIONS = Hash.new { |hash, key| hash[key] = [] }

def collect(node, namespace)
  node.compact_child_nodes.each do |child|
    if child.is_a?(Prism::ClassNode) || child.is_a?(Prism::ModuleNode)
      name = [*namespace, child.constant_path.full_name].join("::")
      superclass = child.is_a?(Prism::ClassNode) && child.superclass ? child.superclass.slice : nil
      DEFINITIONS[name] << Definition.new(name, namespace, superclass, child)
      collect(child, name.split("::")) if child.body
    elsif concerning?(child)
      name = [*namespace, child.arguments.arguments.first.unescaped].join("::")
      DEFINITIONS[name] << Definition.new(name, namespace, nil, child.block)
      collect(child.block, name.split("::"))
    else
      collect(child, namespace)
    end
  end
end

def concerning?(node)
  node.is_a?(Prism::CallNode) && node.receiver.nil? && node.name == :concerning && node.block &&
    node.arguments&.arguments&.first.is_a?(Prism::SymbolNode)
end

Dir.glob(File.join(ROOT, "app/**/*.rb")).sort.each do |file|
  collect(Prism.parse_file(file).value, [])
end

def resolve(reference, namespace)
  return reference.delete_prefix("::") if reference.start_with?("::")

  namespace.size.downto(0) do |depth|
    candidate = [*namespace.first(depth), reference].join("::")
    return candidate if DEFINITIONS.key?(candidate)
  end
  reference
end

def statements(node)
  body = node.respond_to?(:body) ? node.body : node
  body = body.statements if body.is_a?(Prism::BeginNode)
  body.is_a?(Prism::StatementsNode) ? body.body : []
end

def bare_call?(node, *names)
  node.is_a?(Prism::CallNode) && node.receiver.nil? && names.include?(node.name)
end

def arguments(call)
  call.arguments&.arguments || []
end

def options(call)
  hash = arguments(call).find { |argument| argument.is_a?(Prism::KeywordHashNode) }
  (hash&.elements || []).to_h { |element| [element.key.unescaped.to_sym, element.value] }
end

def symbols(node)
  case node
  when Prism::SymbolNode then [node.unescaped]
  when Prism::ArrayNode
    node.elements.flat_map do |element|
      element.is_a?(Prism::SymbolNode) ? [element.unescaped] : raise(ArgumentError, element.slice)
    end
  else raise ArgumentError, node.slice
  end
end

def superclass_of(name)
  definition = DEFINITIONS[name].find(&:superclass)
  definition && resolve(definition.superclass, definition.namespace)
end

def ancestry(name)
  chain = []
  while name && DEFINITIONS.key?(name) && !chain.include?(name)
    chain << name
    name = superclass_of(name)
  end
  [chain, name]
end

def class_statements(node)
  statements(node).flat_map do |statement|
    bare_call?(statement, :included) && statement.block ? class_statements(statement.block) : [statement]
  end
end

def body_statements(name)
  DEFINITIONS[name].flat_map { |definition| class_statements(definition.node).map { |node| [node, definition] } }
end

def each_node(node, &block)
  yield node
  node.compact_child_nodes.each { |child| each_node(child, &block) }
end

def includes(name)
  body_statements(name).flat_map do |node, definition|
    next ["#{definition.name}::#{arguments(node).first.unescaped}"] if concerning?(node)
    next [] unless bare_call?(node, :include)

    arguments(node).map { |argument| resolve(argument.slice, definition.name.split("::")) }
  end
end

def public_methods(name)
  DEFINITIONS[name].flat_map do |definition|
    visibility = :public
    statements(definition.node).each_with_object([]) do |node, names|
      if node.is_a?(Prism::DefNode) && node.receiver.nil?
        names << node.name.to_s if visibility == :public
      elsif bare_call?(node, :private, :protected, :public)
        if arguments(node).empty?
          visibility = node.name
        elsif node.name != :public
          arguments(node).each { |argument| names.delete(argument.unescaped) if argument.is_a?(Prism::SymbolNode) }
        end
      end
    end
  end
end

def modules_of(name, seen = Set.new)
  includes(name).reverse.flat_map do |mod|
    next [] if seen.include?(mod) || !DEFINITIONS.key?(mod)

    seen << mod
    [mod, *modules_of(mod, seen)]
  end
end

def controller_owners(controller)
  chain, = ancestry(controller)
  chain.flat_map { |name| [name, *modules_of(name)] }
end

def action_methods(controller)
  controller_owners(controller).flat_map { |name| public_methods(name) }.to_set
end

def renders_json?(controller, action)
  controller_owners(controller).any? do |owner|
    body_statements(owner).any? do |node, _|
      next false unless node.is_a?(Prism::DefNode) && node.receiver.nil? && node.name.to_s == action

      found = false
      each_node(node) do |child|
        next unless child.is_a?(Prism::CallNode)

        found ||= child.name == :json && child.receiver.is_a?(Prism::LocalVariableReadNode)
        found ||= child.name == :render && child.receiver.nil? && options(child).key?(:json)
      end
      found
    end
  end
end

def mimes(controller)
  controller_owners(controller).reverse.each_with_object({}) do |name, config|
    body_statements(name).each do |node, _|
      if bare_call?(node, :clear_respond_to)
        config.clear
      elsif bare_call?(node, :respond_to) && node.block.nil?
        settings = options(node)
        only = settings[:only] ? symbols(settings[:only]) : []
        except = settings[:except] ? symbols(settings[:except]) : []
        arguments(node).grep(Prism::SymbolNode).each do |mime|
          config[mime.unescaped] = { only: only, except: except }
        end
      end
    rescue ArgumentError => e
      WARNINGS << "#{name}: respond_to with #{e.message}"
    end
  end
end

def accepts_json?(controller_path, action)
  controller = "#{controller_path.camelize}Controller"
  return false unless DEFINITIONS.key?(controller)
  return false unless action_methods(controller).include?(action)

  return true if renders_json?(controller, action)

  config = mimes(controller)["json"]
  return false if config.nil?
  return config[:only].include?(action) unless config[:only].empty?

  config[:except].exclude?(action)
end

class BlueprintView
  attr_reader :fields, :included, :excluded

  def initialize
    @fields = []
    @included = []
    @excluded = []
  end
end

def read_blueprint(name, views, nodes, view, bindings)
  nodes.each do |node|
    value = lambda do |argument|
      case argument
      when Prism::SymbolNode then argument.unescaped
      when Prism::LocalVariableReadNode then bindings.fetch(argument.name)
      else raise ArgumentError, argument.slice
      end
    end

    case node
    when Prism::ConstantWriteNode, Prism::DefNode then next
    when Prism::CallNode
      settings = options(node)
      positional = arguments(node).reject { |argument| argument.is_a?(Prism::KeywordHashNode) }
      field = lambda do |argument|
        display = settings[:name] ? value.(settings[:name]) : value.(argument)
        { name: display, attribute: node.block ? nil : value.(argument) }.compact
      end

      if node.receiver.is_a?(Prism::ArrayNode) && node.name == :each && node.block
        parameter = node.block.parameters.parameters.requireds.first.name
        symbols(node.receiver).each do |item|
          read_blueprint(name, views, statements(node.block), view, bindings.merge(parameter => item))
        end
      elsif bare_call?(node, :identifier)
        views["identifier"].fields << field.(positional.first)
      elsif bare_call?(node, :field)
        views[view].fields << field.(positional.first)
      elsif bare_call?(node, :fields)
        positional.each do |argument|
          views[view].fields << { name: value.(argument), attribute: value.(argument) }
        end
      elsif bare_call?(node, :association)
        views[view].fields << { name: settings[:name] ? value.(settings[:name]) : value.(positional.first) }
      elsif bare_call?(node, :view)
        nested = value.(positional.first)
        views[nested] ||= BlueprintView.new
        read_blueprint(name, views, statements(node.block), nested, bindings)
      elsif bare_call?(node, :include_view, :include_views)
        views[view].included.concat(positional.map(&value))
      elsif bare_call?(node, :exclude, :excludes)
        views[view].excluded.concat(positional.map(&value))
      else
        WARNINGS << "#{name}: unread blueprint call #{node.slice.lines.first.strip}"
      end
    else
      WARNINGS << "#{name}: unread blueprint statement #{node.slice.lines.first.strip}"
    end
  rescue ArgumentError, KeyError => e
    WARNINGS << "#{name}: unread blueprint argument #{e.message}"
  end
end

def blueprint_views(name)
  chain, root = ancestry(name)
  views = { "identifier" => BlueprintView.new, "default" => BlueprintView.new }
  chain.reverse.each do |ancestor|
    read_blueprint(ancestor, views, body_statements(ancestor).map(&:first), "default", {})
  end
  raise ArgumentError unless root == "Blueprinter::Base"

  expand = lambda do |view, seen = Set.new|
    seen << view
    fields = views[view].fields + views[view].included.flat_map { |other| seen.include?(other) ? [] : expand.(other, seen) }
    fields.reject { |field| views[view].excluded.include?(field[:name]) }
  end

  views.keys.to_h do |view|
    fields = expand.(view)
    fields = expand.("identifier") + expand.("default") + fields unless view == "identifier" || view == "default"
    fields = expand.("identifier") + fields if view == "default"
    [view, fields.reverse.uniq { |field| field[:name] }.reverse]
  end
end

Value = Struct.new(:always, :maybe, :unknown) do
  def self.empty = new(Set.new, Set.new, [])
  def self.unknown(node) = new(Set.new, Set.new, [node.slice])
  def +(other) = Value.new(always | other.always, maybe | other.maybe, unknown + other.unknown)
  def maybe! = Value.new(Set.new, always | maybe, unknown)

  def self.either(first, second)
    always = first.always & second.always
    new(always, (first.always | first.maybe | second.always | second.maybe) - always, first.unknown + second.unknown)
  end
end

ALL_COLUMNS = "*"

def all_attributes?(node)
  node = node.receiver if node.is_a?(Prism::CallNode) && node.name == :map && node.block.is_a?(Prism::BlockArgumentNode)
  node.is_a?(Prism::CallNode) && node.name == :keys && node.receiver.is_a?(Prism::CallNode) &&
    node.receiver.receiver.nil? && node.receiver.name == :attributes
end

def guard_return(node)
  return unless node.is_a?(Prism::IfNode) || node.is_a?(Prism::UnlessNode)
  return if (node.is_a?(Prism::IfNode) ? node.subsequent : node.else_clause)

  body = node.statements&.body || []
  body.first if body.size == 1 && body.first.is_a?(Prism::ReturnNode)
end

def evaluate_sequence(nodes, env, conditional, parent)
  result = Value.empty
  nodes.each_with_index do |node, index|
    return evaluate(node, env, conditional, parent) if node.is_a?(Prism::ReturnNode)

    guard = guard_return(node)
    if guard
      returned = evaluate(guard, env.dup, conditional, parent)
      return Value.either(returned, evaluate_sequence(nodes.drop(index + 1), env, conditional, parent))
    end
    result = evaluate(node, env, conditional, parent)
  end
  result
end

def evaluate(node, env, conditional, parent)
  case node
  when nil then Value.empty
  when Prism::StatementsNode then evaluate_sequence(node.body, env, conditional, parent)
  when Prism::BeginNode, Prism::ElseNode then evaluate(node.statements, env, conditional, parent)
  when Prism::ParenthesesNode then evaluate(node.body, env, conditional, parent)
  when Prism::ReturnNode then evaluate(node.arguments&.arguments&.first, env, conditional, parent)
  when Prism::SuperNode, Prism::ForwardingSuperNode then parent.call
  when Prism::ArrayNode
    node.elements.all?(Prism::SymbolNode) ? Value.new(node.elements.to_set(&:unescaped), Set.new, []) : Value.unknown(node)
  when Prism::CallNode
    return Value.new(Set[ALL_COLUMNS], Set.new, []) if all_attributes?(node)
    return Value.unknown(node) unless node.name == :+ && node.receiver && arguments(node).size == 1

    evaluate(node.receiver, env, conditional, parent) + evaluate(arguments(node).first, env, conditional, parent)
  when Prism::LocalVariableWriteNode
    value = evaluate(node.value, env, conditional, parent)
    env[node.name] = conditional ? value.maybe! : value
  when Prism::LocalVariableOperatorWriteNode
    return Value.unknown(node) unless node.binary_operator == :+

    value = evaluate(node.value, env, conditional, parent)
    env[node.name] = env.fetch(node.name, Value.unknown(node)) + (conditional ? value.maybe! : value)
  when Prism::LocalVariableReadNode then env.fetch(node.name) { Value.unknown(node) }
  when Prism::IfNode
    (evaluate(node.statements, env, true, parent) + evaluate(node.subsequent, env, true, parent)).maybe!
  when Prism::UnlessNode
    (evaluate(node.statements, env, true, parent) + evaluate(node.else_clause, env, true, parent)).maybe!
  else Value.unknown(node)
  end
end

def method_definitions(name, method)
  chain, = ancestry(name)
  chain.flat_map { |owner| [owner, *modules_of(owner)] }.flat_map do |owner|
    DEFINITIONS[owner].flat_map do |definition|
      statements(definition.node).select { |node| node.is_a?(Prism::DefNode) && node.receiver.nil? && node.name == method }
    end
  end
end

def attributes(name, method)
  definitions = method_definitions(name, method)
  chain = lambda do |index|
    definition = definitions[index]
    definition ? evaluate(definition.body, {}, false, -> { chain.(index + 1) }) : Value.empty
  end
  chain.(0)
end

def model_setting(name, setting)
  body_statements(name).each do |node, _|
    next unless node.is_a?(Prism::CallNode) && node.receiver.is_a?(Prism::SelfNode) && node.name == :"#{setting}="

    argument = arguments(node).first
    return argument.respond_to?(:unescaped) ? argument.unescaped : argument.slice
  end
  nil
end

def ignored_columns(name)
  chain, = ancestry(name)
  chain.reverse.each_with_object([]) do |ancestor, ignored|
    body_statements(ancestor).each do |node, _|
      next unless node.respond_to?(:receiver) && node.receiver.is_a?(Prism::SelfNode)

      if node.is_a?(Prism::CallNode) && node.name == :ignored_columns=
        ignored.replace(arguments(node).first.elements.map(&:unescaped))
      elsif node.is_a?(Prism::CallOperatorWriteNode) && node.read_name == :ignored_columns && node.binary_operator == :+
        ignored.concat(node.value.elements.map(&:unescaped))
      end
    end
  end
end

def abstract?(name)
  model_setting(name, :abstract_class) == "true"
end

def table_name(name)
  chain, = ancestry(name)
  models = chain.take_while { |ancestor| ancestor != "ApplicationRecord" }.reject { |ancestor| abstract?(ancestor) }
  base = models.last
  model_setting(base, :table_name) || base.demodulize.underscore.pluralize
end

def serializer_overrides(name)
  chain, = ancestry(name)
  chain.take_while { |ancestor| ancestor != "ApplicationRecord" }.flat_map do |ancestor|
    DEFINITIONS[ancestor].flat_map do |definition|
      definition.node.body&.compact_child_nodes.to_a.flat_map do |child|
        found = []
        queue = [child]
        until queue.empty?
          current = queue.shift
          found << current.name.to_s if current.is_a?(Prism::DefNode) && %i[as_json serializable_hash to_json].include?(current.name)
          queue.concat(current.compact_child_nodes)
        end
        found
      end
    end
  end
end

ATTRIBUTE_DSL = %i[serialize attribute alias_attribute store_accessor attr_accessor attr_reader delegate].freeze

def model_statements(name)
  chain, = ancestry(name)
  owners = chain.take_while { |ancestor| ancestor != "ApplicationRecord" }.flat_map { |owner| [owner, *modules_of(owner)] }
  owners.flat_map { |owner| body_statements(owner).map(&:first) }
end

def enum_attributes(name)
  model_statements(name).flat_map do |node|
    next [] unless bare_call?(node, :enum)

    first = arguments(node).first
    case first
    when Prism::SymbolNode then [first.unescaped]
    when Prism::KeywordHashNode then first.elements.map { |element| element.key.unescaped }
    else []
    end
  end.uniq.sort
end

def overridden_attributes(name)
  model_statements(name).flat_map do |node|
    if node.is_a?(Prism::DefNode) && node.receiver.nil?
      [node.name.to_s]
    elsif node.is_a?(Prism::CallNode) && node.receiver.nil? && ATTRIBUTE_DSL.include?(node.name)
      arguments(node).grep(Prism::SymbolNode).map(&:unescaped)
    else []
    end
  end.uniq.sort
end

def model(name)
  overrides = serializer_overrides(name)
  hidden = attributes(name, :hidden_attributes)
  methods = attributes(name, :method_attributes)
  unknown = hidden.unknown.map { |code| "hidden_attributes #{code}" } + methods.unknown.map { |code| "method_attributes #{code}" }
  error = overrides.any? ? "overrides #{overrides.uniq.join(', ')}" : unknown.first

  {
    table: table_name(name),
    hidden: hidden.always.sort,
    ignored: ignored_columns(name),
    enums: enum_attributes(name),
    overridden: overridden_attributes(name),
    methods: (methods.always | methods.maybe).map { |attribute| attribute.delete("?") }.sort,
    error: error,
  }.compact
end

routes = draw_routes.map do |route|
  route.merge(json: accepts_json?(route[:controller], route[:action]))
end

blueprints = DEFINITIONS.keys.select { |name| ancestry(name).last == "Blueprinter::Base" }.sort.to_h do |name|
  [name, blueprint_views(name)]
end

models = DEFINITIONS.keys.select do |name|
  chain, = ancestry(name)
  chain.include?("ApplicationRecord") && name != "ApplicationRecord" && !abstract?(name)
end

File.write(
  ARGV.fetch(1),
  JSON.pretty_generate(
    routes: routes,
    blueprints: blueprints,
    models: models.sort.to_h { |name| [name, model(name)] },
    warnings: WARNINGS.uniq,
  ),
)
