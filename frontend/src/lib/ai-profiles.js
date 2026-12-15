export const AI_PROFILES_PATH = '/api/preferences/ai-profiles';
export const newAiProfileHash = '#new-ai-profile';
export const profilePath = (id) =>
  `${AI_PROFILES_PATH}/${encodeURIComponent(id)}`;

export const aiProviders = [
  { value: 'openai', label: 'OpenAI' },
  { value: 'openai-compatible', label: 'OpenAI-compatible' },
  { value: 'anthropic', label: 'Anthropic' },
  { value: 'cloudflare-workers-ai', label: 'Cloudflare Workers AI' },
];

export function aiRouteProviderLabel(route) {
  if (!route?.provider) return '—';
  const { provider, authMode, recipient } = route;
  // OpenAI profiles use the compatible adapter with a fixed service address.
  const serviceAddress =
    typeof recipient === 'string'
      ? recipient
      : recipient && recipient.origin + recipient.basePath;
  const value =
    provider === 'openai-compatible' &&
    authMode === 'bearer' &&
    serviceAddress === 'https://api.openai.com/v1'
      ? 'openai'
      : provider;
  return (
    aiProviders.find((option) => option.value === value)?.label ?? provider
  );
}

export function routeChoices(options, t) {
  if (!options) return [];
  const { system, profiles = [] } = options;
  const choices = [];
  if (system) {
    const reason =
      system.errorCode ||
      (system.quota?.available === false ? 'AI_DAILY_QUOTA_EXCEEDED' : null);
    choices.push({
      value: 'system',
      label: t('app.aiSummary.systemChoice'),
      selection: { source: 'system' },
      disabled: Boolean(reason || !system.route),
      reason,
      model: system.route?.model,
    });
  }
  for (const profile of profiles) {
    if (profile.type !== 'generative') continue;
    choices.push({
      value: profile.id,
      label: profile.name,
      selection: { source: 'profile', profileId: profile.id },
      disabled: profile.personalReadiness?.generationRouteReady !== true,
      reason: profile.personalReadiness?.reason,
      model: profile.route?.model,
      revision: profile.routeRevision,
    });
  }
  for (const grant of options.sharedProfiles || []) {
    if (
      grant.remaining < 1 ||
      (grant.operation !== undefined && grant.operation !== 'summary') ||
      (grant.profileType !== undefined && grant.profileType !== 'generative')
    )
      continue;
    choices.push({
      value: 'shared:' + (grant.profileId ?? grant.grantId),
      label: grant.profileName,
      model: grant.model,
      profileOwnerName: grant.profileOwnerName,
      remaining: grant.remaining,
      selection: { source: 'shared', grantId: grant.grantId },
      disabled: !grant.available,
      reason: grant.reason,
    });
  }
  return choices;
}

export function initialRouteChoice(options, choices) {
  const preferred = options.defaultProfileId || 'system';
  if (choices.some((item) => item.value === preferred && !item.disabled))
    return preferred;
  const system = choices.find((item) => item.value === 'system');
  if (
    options.system?.route &&
    system &&
    (!system.disabled || system.reason === 'AI_DAILY_QUOTA_EXCEEDED') &&
    (!options.defaultProfileId ||
      !choices.some((item) => item.value !== 'system' && !item.disabled))
  )
    return 'system';
  return '';
}

export function canRequestSummary(snapshot) {
  if (!snapshot?.routeOptions)
    return Boolean(snapshot?.capabilities?.canGenerate);
  return !snapshot.routeOptions.unavailableReason;
}
