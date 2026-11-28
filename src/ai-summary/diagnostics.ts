// Node's HTTPS Agent diagnostics can print request options including credentials.
// Fail closed for an explicit sensitive debug namespace; never mutate global env.
function glob(pattern: string, value: string) {
  let i = 0,
    j = 0,
    star = -1,
    checkpoint = 0;
  while (j < value.length) {
    if (pattern[i] === value[j]) {
      i++;
      j++;
    } else if (pattern[i] === '*') {
      star = i++;
      checkpoint = j;
    } else if (star !== -1) {
      i = star + 1;
      j = ++checkpoint;
    } else return false;
  }
  while (pattern[i] === '*') i++;
  return i === pattern.length;
}
export function assertSafeTransportDiagnostics(value = process.env.NODE_DEBUG) {
  if (
    value
      ?.toLowerCase()
      .split(/[,\s]+/)
      .some((name) => glob(name, 'http') || glob(name, 'https'))
  )
    throw new Error('AI_TRANSPORT_DIAGNOSTICS_UNSAFE');
}
