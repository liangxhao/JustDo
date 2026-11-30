import type { OpenClawModelChoice } from '@shared/openclaw/models';

import type { Model } from '@/features/models/modelSlice';
import { toOpenClawModelRef } from '@/features/models/openclawModelRef';

export const enrichModelsFromOpenClawCatalog = (
  models: Model[],
  catalog: OpenClawModelChoice[],
): Model[] => {
  if (catalog.length === 0) return models;

  const catalogByRef = new Map(
    catalog.map(choice => [`${choice.provider}/${choice.id}`.toLowerCase(), choice]),
  );

  const enriched = models.map(model => {
    const choice = catalogByRef.get(toOpenClawModelRef(model).toLowerCase());
    if (!choice) return model;

    return {
      ...model,
      available: choice.available,
      unavailableReason: choice.unavailableReason,
      supportsImage: choice.input ? choice.input.includes('image') : model.supportsImage,
      contextLength: choice.contextWindow ?? model.contextLength,
      reasoning: choice.reasoning,
      supportsTools: choice.supportsTools,
    };
  });
  const existingRefs = new Set(models.map(model => toOpenClawModelRef(model).toLowerCase()));
  const addedRefs = new Set<string>();
  for (const choice of catalog) {
    const ref = `${choice.provider}/${choice.id}`;
    if (!choice.isExternal || existingRefs.has(ref.toLowerCase()) || addedRefs.has(ref)) continue;
    addedRefs.add(ref);
    enriched.push({
      id: choice.id,
      name: choice.name,
      provider: choice.provider,
      providerKey: choice.provider,
      isExternal: true,
      available: choice.available,
      unavailableReason: choice.unavailableReason,
      supportsImage: choice.input?.includes('image'),
      contextLength: choice.contextWindow,
      reasoning: choice.reasoning,
      supportsTools: choice.supportsTools,
    });
  }
  return enriched;
};
