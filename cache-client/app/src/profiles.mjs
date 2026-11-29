export function serverOrigin(input) {
  const url = new URL(input);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.search || url.hash || url.pathname !== '/')
    throw new Error('Use an HTTP(S) server origin without credentials, query, or subpath');
  return url.origin;
}

export function profileName(origin, name) {
  return (String(name ?? '').trim() || new URL(origin).host).slice(0, 60);
}
