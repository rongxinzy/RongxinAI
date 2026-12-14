/**
 * Full-featured static Markdown pipeline: Streamdown with code (Shiki via
 * AiPre header + copy button) and math (KaTeX incl. mhchem) plugins. Loaded on
 * demand so plain-prose surfaces never pay for the Shiki/KaTeX runtimes
 * (issue #141, same strategy as chat's richMessageResponse).
 */
import 'katex/dist/katex.min.css';
import 'katex/contrib/mhchem';

import { code } from '@streamdown/code';
import { math } from '@streamdown/math';
import { AiPre } from '@shared/components/ai-elements/streamdown-code-block';
import React, { useEffect, useMemo, useState } from 'react';
import { Streamdown, type StreamdownProps } from 'streamdown';

type StreamdownPlugins = NonNullable<StreamdownProps['plugins']>;
type MermaidPlugin = StreamdownPlugins['mermaid'];

const MERMAID_CONTENT_PATTERN = /(?:```|~~~)\s*mermaid\b/i;
const baseRichPlugins: StreamdownPlugins = { code, math };

let loadedMermaidPlugin: MermaidPlugin | null = null;
let pendingMermaidPlugin: Promise<MermaidPlugin> | null = null;
const loadMermaidPlugin = (): Promise<MermaidPlugin> => {
  pendingMermaidPlugin ??= import('@streamdown/mermaid').then(mod => {
    loadedMermaidPlugin = mod.mermaid;
    return mod.mermaid;
  });
  return pendingMermaidPlugin;
};

const RichStaticMarkdown: React.FC<
  Omit<StreamdownProps, 'children'> & {
    processed: string;
    components: StreamdownProps['components'];
  }
> = ({ processed, components, ...props }) => {
  const needsMermaid = MERMAID_CONTENT_PATTERN.test(processed);
  const [mermaidPlugin, setMermaidPlugin] = useState<MermaidPlugin | null>(() =>
    needsMermaid ? loadedMermaidPlugin : null,
  );

  useEffect(() => {
    if (!needsMermaid || mermaidPlugin) return;
    if (loadedMermaidPlugin) {
      setMermaidPlugin(loadedMermaidPlugin);
      return;
    }
    let cancelled = false;
    void loadMermaidPlugin().then(plugin => {
      if (!cancelled) setMermaidPlugin(plugin);
    });
    return () => {
      cancelled = true;
    };
  }, [needsMermaid, mermaidPlugin]);

  const plugins = useMemo<StreamdownPlugins>(
    () => (mermaidPlugin ? { code, math, mermaid: mermaidPlugin } : baseRichPlugins),
    [mermaidPlugin],
  );

  return (
    <Streamdown plugins={plugins} components={{ pre: AiPre, ...components }} {...props}>
      {processed}
    </Streamdown>
  );
};

export default RichStaticMarkdown;
