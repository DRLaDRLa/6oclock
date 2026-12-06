import axios, { InternalAxiosRequestConfig } from 'axios';

import { POST_FORMAT, postFormatInterceptor } from './format';

const apply = (url: string, params?: Record<string, unknown>) =>
  postFormatInterceptor({ url, params } as InternalAxiosRequestConfig).params;

describe('postFormatInterceptor', () => {
  it.each([
    '/posts.json',
    '/posts/random.json',
    '/posts/123.json',
    '/posts/123/update_iqdb.json',
    '/posts/123/show_seq.json',
    '/posts/123/mark_as_translated.json',
    '/post_events.json',
    '/favorites.json',
    '/popular.json',
  ])('pins the response format on %s', (url) => {
    expect(apply(url)).toMatchObject({ mode: POST_FORMAT.mode });
  });

  it.each([
    '/tickets.json',
    '/users.json',
    '/post_flags.json',
    '/post_versions.json',
    '/posts',
    '/posts.json/extra',
  ])('leaves %s alone', (url) => {
    expect(apply(url)).toBeUndefined();
  });

  it.each([
    '/posts.json?tags=canine',
    '/posts/123.json?expand=1',
    '/post_events.json?page=2',
  ])('pins the format on %s, whose path carries a query', (url) => {
    expect(apply(url)).toMatchObject({ mode: POST_FORMAT.mode });
  });

  it('reads the path out of an absolute url', () => {
    expect(apply('https://e621.net/posts.json?tags=canine')).toMatchObject({
      mode: POST_FORMAT.mode,
    });
  });

  it('keeps the caller’s own parameters', () => {
    expect(apply('/posts.json', { tags: 'canine', limit: 10 })).toMatchObject({
      tags: 'canine',
      limit: 10,
      mode: POST_FORMAT.mode,
    });
  });

  it('handles an absolute url', () => {
    expect(apply('https://e621.net/posts.json')).toMatchObject({
      mode: POST_FORMAT.mode,
    });
  });

  it.each<[string, Record<string, unknown> | undefined]>([
    ['/posts.json', { v1: 'true', mode: 'thumbnail', tags: 'canine' }],
    ['/posts.json?v1=true&mode=thumbnail&tags=canine', undefined],
    [
      'https://e621.net/posts.json?v1=true&mode=thumbnail&tags=canine',
      undefined,
    ],
  ])('overrides a caller choosing another format on %s', (url, params) => {
    const query = new URL(
      axios.getUri(
        postFormatInterceptor({
          baseURL: 'https://e621.net',
          url,
          params,
        } as InternalAxiosRequestConfig),
      ),
    ).searchParams;

    expect([...query].sort()).toEqual([
      ['mode', POST_FORMAT.mode],
      ['tags', 'canine'],
    ]);
  });
});
