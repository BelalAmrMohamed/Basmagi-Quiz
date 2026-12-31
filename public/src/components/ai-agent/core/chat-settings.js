import {
  PROVIDERS,
  getActiveRequestConfig,
  getSelectedProvider,
  setSelectedProvider,
  getSelectedModel,
  getModelsForProvider,
  setSelectedModel,
  getOwnKey,
  hasStoredOwnKey,
  setKeySource,
  getEffortLevelsForModel,
  getSelectedEffort,
  setSelectedEffort,
} from "../ai-agent-settings.js";
import { fetchPlatformUsage, getCachedPlatformProviders, formatReset } from "../ai-agent-usage.js";

export { getActiveRequestConfig, setKeySource };

/** Providers that actually work for this user: saved own key OR platform key available. */
function buildAvailableProviders(platformIds = getCachedPlatformProviders()) {
  const active = getSelectedProvider();
  const platformSet = new Set(platformIds);
  return PROVIDERS
    .filter((p) => p.value === active || hasStoredOwnKey(p.value) || platformSet.has(p.value))
    .map(({ value, label, sub }) => ({
      id: value,
      label,
      sub,
      hasOwnKey: hasStoredOwnKey(value),
      hasPlatformKey: platformSet.has(value),
    }));
}

export function createChatSettings({ rich, options, appendError, onModelChange }) {
  function buildModelConfig() {
    const provider = getSelectedProvider();
    const models = getModelsForProvider(provider);
    const { hasKey, hasSavedKey } = getOwnKey(provider);
    const isGoogle = provider === "google";
    const current = getSelectedModel() || (models[0] && models[0].value) || "";
    // Thinking-level menu only for models that support it, with only the levels they accept.
    const levelsForModel = getEffortLevelsForModel(provider, current);
    const effortLevels = levelsForModel.length ? levelsForModel.map(({ value, label, hint }) => ({ id: value, label, hint })) : null;
    const stored = getSelectedEffort(provider);
    const selectedEffort = effortLevels && effortLevels.some((e) => e.id === stored) ? stored : "auto";
    return {
      providers: buildAvailableProviders(),
      loadProviders: async () => {
        const data = await fetchPlatformUsage().catch(() => null);
        const ids = Array.isArray(data?.groups) ? data.groups.map((g) => g.id) : getCachedPlatformProviders();
        return buildAvailableProviders(ids);
      },
      selectedProvider: provider,
      onProviderChange: (nextProvider) => {
        if (nextProvider !== getSelectedProvider()) {
          setSelectedProvider(nextProvider);
          onModelChange?.();
        }
        return buildModelConfig();
      },
      items: models.map(({ value, label, description, badge, platformFree, vision, hasThinking }) => {
        const caps = [];
        if (vision) caps.push("صور");
        else caps.push("نص + OCR");
        if (hasThinking) caps.push("تفكير");
        return {
          id: value,
          label,
          description,
          badge,
          caps,
          locked: isGoogle && !hasKey && !platformFree,
        };
      }),
      value: current,
      keySource: hasKey ? "own" : "platform",
      disabled: false,
      effortLevels,
      selectedEffort,
      usage: {
        load: () => fetchPlatformUsage(),
        source: hasKey ? "own" : "platform",
        hasSavedKey,
        provider,
        formatReset,
        onSourceChange: (nextSource) => {
          setKeySource(getSelectedProvider(), nextSource);
          refreshModelBarOptions();
          onModelChange?.();
        },
      },
      onChange: (id) => { setSelectedModel(getSelectedProvider(), id); refreshModelBarOptions(); onModelChange?.(); },
      onLockedClick: (lockedItem) => {
        appendError(`نموذج "${lockedItem.label}" متاح فقط عند استخدام مفتاح API الخاص بك. انتقل إلى الإعدادات لإضافة مفتاحك.`);
        if (typeof options.onOpenSettings === "function") options.onOpenSettings();
        else [...document.querySelectorAll(".ai-agent-sidebar-btn")].find((button) => button.textContent.includes("الإعدادات"))?.click();
      },
      onEffortChange: (effId) => { setSelectedEffort(getSelectedProvider(), effId); refreshModelBarOptions(); },
    };
  }

  function refreshModelBarOptions() {
    rich.setModels(buildModelConfig());
  }

  // Pre-fetch platform availability lazily so the provider submenu and key-source switch are instant.
  void fetchPlatformUsage().then(() => refreshModelBarOptions()).catch(() => {});
  refreshModelBarOptions();
  return { refreshModelBarOptions, getActiveRequestConfig };
}
