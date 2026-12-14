'use client';

import { cn } from '@shared/lib/utils';
import { cjk } from '@streamdown/cjk';
import { code } from '@streamdown/code';
import type { ComponentProps } from 'react';
import React, { memo, useEffect, useMemo, useState } from 'react';
import { Streamdown, type StreamdownProps } from 'streamdown';

import { AiPre } from '@shared/components/ai-elements/streamdown-code-block';
import { LinkSafetyModal } from './linkSafetyModal';

type StreamdownPlugins = NonNullable<StreamdownProps['plugins']>;
type MathPlugin = StreamdownPlugins['math'];
type MermaidPlugin = StreamdownPlugins['mermaid'];

const MATH_CONTENT_PATTERN = /\$\$|\\\(|\\\[|\$[^$\n]+?\$/;
const MERMAID_CONTENT_PATTERN = /(?:```|~~~)\s*mermaid\b/i;

const baseRichPlugins: StreamdownPlugins = { cjk, code };
const defaultRichComponents: StreamdownProps['components'] = { pre: AiPre };

let loadedMathPlugin: MathPlugin | null = null;
let pendingMathPlugin: Promise<MathPlugin> | null = null;
const loadMathPlugin = (): Promise<MathPlugin> => {
  pendingMathPlugin ??= import('./katexMathPlugin').then(mod => {
    loadedMathPlugin = mod.math;
    return mod.math;
  });
  return pendingMathPlugin;
};

let loadedMermaidPlugin: MermaidPlugin | null = null;
let pendingMermaidPlugin: Promise<MermaidPlugin> | null = null;
const loadMermaidPlugin = (): Promise<MermaidPlugin> => {
  pendingMermaidPlugin ??= import('@streamdown/mermaid').then(mod => {
    loadedMermaidPlugin = mod.mermaid;
    return mod.mermaid;
  });
  return pendingMermaidPlugin;
};

// 2026/09/15 lixiang  外链确认弹窗换为 portal 到 body 的自定义弹窗，避免被消息祖先节点裁剪（见 linkSafetyModal.tsx）
const linkSafety: StreamdownProps['linkSafety'] = {
  enabled: true,
  renderModal: props => <LinkSafetyModal {...props} />,
};

/**
 * Rich Streamdown pipeline. Code highlighting loads immediately with this
 * module, while KaTeX (`@streamdown/math`) and Mermaid (`@streamdown/mermaid`)
 * stay unloaded until a message actually contains math or mermaid blocks.
 */
const RichMessageResponse: React.FC<ComponentProps<typeof Streamdown>> = memo(
  ({ className, components, children, ...props }) => {
    const text = typeof children === 'string' ? children : '';
    const needsMath = MATH_CONTENT_PATTERN.test(text);
    const needsMermaid = MERMAID_CONTENT_PATTERN.test(text);

    const [mathPlugin, setMathPlugin] = useState<MathPlugin | null>(() =>
      needsMath ? loadedMathPlugin : null,
    );
    const [mermaidPlugin, setMermaidPlugin] = useState<MermaidPlugin | null>(() =>
      needsMermaid ? loadedMermaidPlugin : null,
    );

    useEffect(() => {
      if (!needsMath || mathPlugin) return;
      if (loadedMathPlugin) {
        setMathPlugin(loadedMathPlugin);
        return;
      }
      let cancelled = false;
      void loadMathPlugin().then(plugin => {
        if (!cancelled) setMathPlugin(plugin);
      });
      return () => {
        cancelled = true;
      };
    }, [needsMath, mathPlugin]);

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

    const plugins = useMemo<StreamdownPlugins>(() => {
      if (!mathPlugin && !mermaidPlugin) return baseRichPlugins;
      return {
        cjk,
        code,
        ...(mathPlugin ? { math: mathPlugin } : {}),
        ...(mermaidPlugin ? { mermaid: mermaidPlugin } : {}),
      };
    }, [mathPlugin, mermaidPlugin]);

    // 2026/09/20 lixiang  合并而非覆盖：否则调用方 components.a 会丢掉 pre:AiPre，代码块按钮掉出标题栏
    // Keep reference stable across streaming frames so Streamdown's block-level memo is not invalidated.
    const mergedComponents = useMemo(
      () => (components ? { pre: AiPre, ...components } : defaultRichComponents),
      [components],
    );

    return (
      <Streamdown
        className={cn('size-full [&>*:first-child]:mt-0 [&>*:last-child]:mb-0', className)}
        plugins={plugins}
        components={mergedComponents}
        linkSafety={linkSafety}
        {...props}
      >
        {children}
      </Streamdown>
    );
  },
);

RichMessageResponse.displayName = 'RichMessageResponse';

export default RichMessageResponse;
