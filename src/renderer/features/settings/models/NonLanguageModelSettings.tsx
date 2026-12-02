import React from 'react';

import { NativeVideoModelSettings } from './NativeVideoModelSettings';
import NonLanguageModelEditor, { type NonLanguageModelEditorProps } from './NonLanguageModelEditor';

export { parseDiscoveredVoices, parseOpenApiDefaultModels } from './NonLanguageModelEditor';
export {
  buildNonLanguageModelEndpointPreview,
  buildNonLanguageModelModelsUrl,
  type NonLanguageModelKind,
  normalizeNonLanguageModelBaseUrl,
} from './nonLanguageModelUrls';

type Props = Pick<
  NonLanguageModelEditorProps,
  | 'kind'
  | 'category'
  | 'setCategory'
  | 'initialBuiltinModels'
  | 'initialProviderId'
  | 'builtinEmbeddingCatalog'
  | 'connectionTestDialogHost'
>;

const NonLanguageModelSettings: React.FC<Props> = props =>
  props.kind === 'video' ? (
    <NativeVideoModelSettings {...props} />
  ) : (
    <NonLanguageModelEditor {...props} />
  );

export default NonLanguageModelSettings;
