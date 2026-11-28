// The server renders this canonical prefix before assets and the first API call.
// Missing DOM metadata is the root deployment used by SSR and unit fixtures.
export function readBasePath(root = globalThis.document) {
  return (
    root
      ?.querySelector?.('meta[name="ohmyretro-base-path"]')
      ?.getAttribute('content') || ''
  );
}

export const basePath = readBasePath();

// Only logical app paths belong here, never external, blob or server DTO URLs.
export function appPath(path, prefix = basePath) {
  return `${prefix}${path}`;
}

export function logicalPath(pathname, prefix = basePath) {
  if (!prefix) return pathname;
  if (pathname === prefix) return '/';
  return pathname.startsWith(`${prefix}/`)
    ? pathname.slice(prefix.length)
    : null;
}
