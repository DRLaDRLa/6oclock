import { InternalAxiosRequestConfig } from 'axios';

/**
 * I am gonna be real with you, gang.
 *
 * Having multiple response formats under a single endpoint behind a "mode" query parameter
 * is the possibly worst design for any REST endpoint you could imagine, if you then
 * want to model it inside openapi.
 *
 * And because I don't want to deal with that shit, we lock our entire generated client
 * into the format we want.
 */
export const POST_FORMAT = { format: 'v2', mode: 'extended' } as const;

const FORMATTED_PATHS = [
  /^\/posts\.json$/,
  /^\/posts\/random\.json$/,
  /^\/posts\/\d+\.json$/,
  /^\/posts\/\d+\/(update_iqdb|show_seq|mark_as_translated)\.json$/,
  /^\/post_events\.json$/,
  /^\/favorites\.json$/,
  /^\/popular\.json$/,
];

export const postFormatInterceptor = (
  config: InternalAxiosRequestConfig,
): InternalAxiosRequestConfig => {
  const url = config.url ?? '';
  const absolute = url.startsWith('http');
  const parsed = new URL(url, 'https://e621.net');

  if (!FORMATTED_PATHS.some((pattern) => pattern.test(parsed.pathname))) {
    return config;
  }

  if (parsed.searchParams.has('v1') || parsed.searchParams.has('mode')) {
    parsed.searchParams.delete('v1');
    parsed.searchParams.delete('mode');
    config.url = absolute
      ? parsed.toString()
      : `${parsed.pathname}${parsed.search}`;
  }

  config.params = {
    ...config.params,
    v1: undefined,
    mode: POST_FORMAT.mode,
  };
  return config;
};
