import type {
  AppHistoryPresentation,
  AppHistoryPresentationModule,
} from '@app-plugin/sdk/history-presentation';

const presentationFunctions = ['text', 'displayText', 'nativeInput', 'replyMirror'] as const;

export function readAppHistoryPresentation(module: AppHistoryPresentationModule): AppHistoryPresentation {
  if (Object.keys(module).some(key => key !== 'presentation')) throw new Error('appPluginIncompatible');
  const value = module.presentation;
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some(key => key !== 'translations' &&
      !presentationFunctions.some(name => name === key)) ||
    presentationFunctions.some(key => value[key] !== undefined && typeof value[key] !== 'function')
  ) throw new Error('appPluginIncompatible');
  return value;
}

type NativeInput = NonNullable<ReturnType<NonNullable<AppHistoryPresentation['nativeInput']>>>;

export function isAppHistoryNativeInput(value: unknown): value is NativeInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const input = value as Partial<NativeInput>;
  return typeof input.senderLabelKey === 'string' && typeof input.senderId === 'string' &&
    input.senderLabelKey.length <= 128 && input.senderId.length <= 256;
}
