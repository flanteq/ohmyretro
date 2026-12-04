'use strict';

const manifestTypes = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.docker.distribution.manifest.v2+json',
];

async function assertTagAbsent({ image, actor, token }, request = fetch) {
  const target =
    /^ghcr\.io\/([a-z0-9_.-]+\/[a-z0-9_.-]+):((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/.exec(
      image,
    );
  if (!target || !actor || !token)
    throw new Error('GHCR image or credentials are missing or invalid');
  const [, repository, version] = target;
  const tokenUrl = new URL('https://ghcr.io/token');
  tokenUrl.searchParams.set('service', 'ghcr.io');
  tokenUrl.searchParams.set('scope', `repository:${repository}:pull,push`);
  const credentials = Buffer.from(`${actor}:${token}`).toString('base64');
  const authorization = await registryRequest(request, tokenUrl, {
    Authorization: `Basic ${credentials}`,
  });
  if (!authorization.ok)
    throw new Error(`GHCR authorization returned HTTP ${authorization.status}`);
  const payload = await authorization.json().catch(() => null);
  const bearer = payload?.token ?? payload?.access_token;
  if (typeof bearer !== 'string' || !/^[A-Za-z0-9._~+\/=-]+$/.test(bearer)) {
    throw new Error('GHCR authorization did not return a bearer token');
  }
  const manifest = await registryRequest(
    request,
    `https://ghcr.io/v2/${repository}/manifests/${version}`,
    {
      Accept: manifestTypes.join(', '),
      Authorization: `Bearer ${bearer}`,
    },
  );
  if (manifest.status === 200)
    throw new Error(`Release image already exists: ${image}`);
  if (manifest.status === 404) {
    const body = await manifest.json().catch(() => null);
    const errors = body?.errors;
    if (
      Array.isArray(errors) &&
      errors.length > 0 &&
      errors.every((error) =>
        ['MANIFEST_UNKNOWN', 'NAME_UNKNOWN'].includes(error?.code),
      )
    )
      return;
  }
  throw new Error(
    `GHCR did not confirm the tag is absent (HTTP ${manifest.status})`,
  );
}

async function registryRequest(request, url, headers) {
  try {
    return await request(url, {
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new Error('GHCR request failed');
  }
}

if (require.main === module) {
  const {
    RELEASE_IMAGE: image,
    GITHUB_ACTOR: actor,
    GHCR_TOKEN: token,
  } = process.env;
  assertTagAbsent({ image, actor, token }).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
module.exports = { assertTagAbsent };
