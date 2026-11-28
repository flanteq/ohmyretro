// Pure installation-path helpers, shared by config validation and server guards.
function normalizeBasePath(value = '') {
  if (value === '' || value === '/') return '';
  if (
    typeof value !== 'string' ||
    value.length > 512 ||
    !/^\/[A-Za-z0-9_-]{1,64}(?:\/[A-Za-z0-9_-]{1,64})*\/?$/.test(value)
  )
    throw new Error('APP_BASE_PATH_INVALID');
  return value.endsWith('/') ? value.slice(0, -1) : value;
}
function appPath(basePath, logical) {
  return `${basePath}${logical}`;
}
function logicalPath(basePath, target) {
  // Only origin-form request targets are supported. Express can route absolute
  // URLs by their pathname; never let those skip the path-based security policy.
  if (!target.startsWith('/') || target.startsWith('//')) return null;
  const pathname = target.split('?')[0];
  if (!basePath) return pathname;
  if (pathname === basePath) return '/';
  return pathname.startsWith(`${basePath}/`)
    ? pathname.slice(basePath.length)
    : null;
}
module.exports = { normalizeBasePath, appPath, logicalPath };
