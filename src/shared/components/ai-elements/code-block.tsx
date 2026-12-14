'use client';

import { Button } from '@shared/components/ui/button';

import { cn } from '@shared/lib/utils';
import { CheckIcon, CopyIcon } from 'lucide-react';
import type { ComponentProps, CSSProperties, HTMLAttributes } from 'react';
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { BundledLanguage, BundledTheme, HighlighterGeneric, ThemedToken } from 'shiki';
import { bundledLanguagesInfo } from 'shiki/langs';

// Shiki uses bitflags for font styles: 1=italic, 2=bold, 4=underline
const isItalic = (fontStyle: number | undefined) => fontStyle && fontStyle & 1;
const isBold = (fontStyle: number | undefined) => fontStyle && fontStyle & 2;
const isUnderline = (fontStyle: number | undefined) => fontStyle && fontStyle & 4;

// Transform tokens to include pre-computed keys to avoid noArrayIndexKey lint
interface KeyedToken {
  token: ThemedToken;
  key: string;
}
interface KeyedLine {
  tokens: KeyedToken[];
  key: string;
}

const addKeysToTokens = (lines: ThemedToken[][]): KeyedLine[] =>
  lines.map((line, lineIdx) => ({
    key: `line-${lineIdx}`,
    tokens: line.map((token, tokenIdx) => ({
      key: `line-${lineIdx}-${tokenIdx}`,
      token,
    })),
  }));

// Token rendering component
const TokenSpan = ({ token }: { token: ThemedToken }) => (
  <span
    className="dark:bg-(--shiki-dark-bg)! dark:text-(--shiki-dark)!"
    style={
      {
        backgroundColor: token.bgColor,
        color: token.color,
        fontStyle: isItalic(token.fontStyle) ? 'italic' : undefined,
        fontWeight: isBold(token.fontStyle) ? 'bold' : undefined,
        textDecoration: isUnderline(token.fontStyle) ? 'underline' : undefined,
        ...token.htmlStyle,
      } as CSSProperties
    }
  >
    {token.content}
  </span>
);

// Line number styles using CSS counters
const LINE_NUMBER_CLASSES = cn(
  'block',
  'before:content-[counter(line)]',
  'before:inline-block',
  'before:[counter-increment:line]',
  'before:w-8',
  'before:mr-4',
  'before:text-right',
  'before:text-muted-foreground/50',
  'before:font-mono',
  'before:select-none',
);

export const CodeBlockHeaderSurface = {
  Default: 'default',
  Seamless: 'seamless',
} as const;
export type CodeBlockHeaderSurface =
  (typeof CodeBlockHeaderSurface)[keyof typeof CodeBlockHeaderSurface];

// Line rendering component
const LineSpan = ({
  keyedLine,
  showLineNumbers,
}: {
  keyedLine: KeyedLine;
  showLineNumbers: boolean;
}) => (
  <span className={showLineNumbers ? LINE_NUMBER_CLASSES : 'block'}>
    {keyedLine.tokens.length === 0
      ? '\n'
      : keyedLine.tokens.map(({ token, key }) => <TokenSpan key={key} token={token} />)}
  </span>
);

// Types
type CodeBlockProps = HTMLAttributes<HTMLDivElement> & {
  code: string;
  language: string;
  showLineNumbers?: boolean;
  /** Defer Shiki tokenization while a streamed fence is still open. */
  skipHighlight?: boolean;
  /** Compact density (12px font / 12px padding) for tool detail blocks. */
  compact?: boolean;
};

interface TokenizedCode {
  tokens: ThemedToken[][];
  fg: string;
  bg: string;
}

interface CodeBlockContextType {
  code: string;
}

// Context
const CodeBlockContext = createContext<CodeBlockContextType>({
  code: '',
});

// Single shared Shiki highlighter instance (avoids spawning one Oniguruma WASM VM per language)
let sharedHighlighterPromise: Promise<HighlighterGeneric<BundledLanguage, BundledTheme>> | null =
  null;
const loadingLanguages = new Map<BundledLanguage, Promise<void>>();

// Token cache (bounded LRU by both entry count and source char budget)
const MAX_TOKENS_CACHE_ENTRIES = 256;
const MAX_TOKENS_CACHE_CHARS = 2 * 1024 * 1024;
const tokensCache = new Map<string, { value: TokenizedCode; chars: number }>();
let tokensCacheChars = 0;

// Subscribers and in-flight dedup for async token updates
const subscribers = new Map<string, Set<(result: TokenizedCode) => void>>();
const inFlightHighlights = new Set<string>();

const LANGUAGE_ALIASES: Record<string, BundledLanguage> = {
  pyt: 'python',
};

// Language ids and aliases are tiny metadata, safe to keep eager; the
// Shiki core and grammars load on first highlight instead (issue #141).
// Aliases (js, ts, py, bash, …) resolve to their canonical grammar id,
// matching the previous bundledLanguages key lookup.
const LANGUAGE_ID_BY_ALIAS = new Map<string, BundledLanguage>();
for (const info of bundledLanguagesInfo) {
  LANGUAGE_ID_BY_ALIAS.set(info.id, info.id as BundledLanguage);
  for (const alias of info.aliases ?? []) {
    LANGUAGE_ID_BY_ALIAS.set(alias, info.id as BundledLanguage);
  }
}

/** Normalize transient or unsupported Markdown language labels before Shiki loads them. */
export const normalizeCodeLanguage = (language: string): BundledLanguage | null => {
  const normalized = language.trim().toLowerCase();
  const alias = LANGUAGE_ALIASES[normalized];
  if (alias) return alias;
  return LANGUAGE_ID_BY_ALIAS.get(normalized) ?? null;
};

const getTokensCacheKey = (code: string, language: string) => {
  const start = code.slice(0, 100);
  const end = code.length > 100 ? code.slice(-100) : '';
  return `${language}:${code.length}:${start}:${end}`;
};

const getSharedHighlighter = (): Promise<HighlighterGeneric<BundledLanguage, BundledTheme>> => {
  if (!sharedHighlighterPromise) {
    // Shiki core loads on first highlight rather than at app startup; use the JS
    // regex engine to avoid allocating an Oniguruma WASM VM in renderer memory.
    sharedHighlighterPromise = Promise.all([import('shiki'), import('shiki/engine/javascript')])
      .then(([{ createHighlighter, createCssVariablesTheme }, { createJavaScriptRegexEngine }]) =>
        createHighlighter({
          langs: [],
          themes: [
            createCssVariablesTheme({ name: 'zhiyuan', variablePrefix: '--zy-syntax-shiki-' }),
          ],
          engine: createJavaScriptRegexEngine({ forgiving: true }),
        }),
      )
      .catch(error => {
        sharedHighlighterPromise = null;
        throw error;
      });
  }
  return sharedHighlighterPromise;
};

const getHighlighter = async (
  language: BundledLanguage,
): Promise<HighlighterGeneric<BundledLanguage, BundledTheme>> => {
  const highlighter = await getSharedHighlighter();
  if (!highlighter.getLoadedLanguages().includes(language)) {
    let pending = loadingLanguages.get(language);
    if (!pending) {
      pending = highlighter.loadLanguage(language).finally(() => {
        loadingLanguages.delete(language);
      });
      loadingLanguages.set(language, pending);
    }
    await pending;
  }
  return highlighter;
};

// Create raw tokens for immediate display while highlighting loads
const createRawTokens = (code: string): TokenizedCode => ({
  bg: 'transparent',
  fg: 'inherit',
  tokens: code.split('\n').map(line =>
    line === ''
      ? []
      : [
          {
            color: 'inherit',
            content: line,
          } as ThemedToken,
        ],
  ),
});

const cacheTokens = (key: string, value: TokenizedCode, chars: number): void => {
  const existing = tokensCache.get(key);
  if (existing) {
    tokensCacheChars -= existing.chars;
    tokensCache.delete(key);
  }
  tokensCache.set(key, { value, chars });
  tokensCacheChars += chars;
  while (
    tokensCache.size > MAX_TOKENS_CACHE_ENTRIES ||
    (tokensCacheChars > MAX_TOKENS_CACHE_CHARS && tokensCache.size > 1)
  ) {
    const oldest = tokensCache.keys().next().value;
    if (oldest === undefined) break;
    const evicted = tokensCache.get(oldest);
    if (evicted) tokensCacheChars -= evicted.chars;
    tokensCache.delete(oldest);
  }
};

/** Pure synchronous cache lookup safe to call during render (no side effects). */
const getCachedTokens = (code: string, language: string): TokenizedCode | null => {
  const normalizedLanguage = normalizeCodeLanguage(language);
  if (!normalizedLanguage) return null;
  const key = getTokensCacheKey(code, normalizedLanguage);
  const cached = tokensCache.get(key);
  if (!cached) return null;
  // Refresh LRU order
  tokensCache.delete(key);
  tokensCache.set(key, cached);
  return cached.value;
};

// Deduplicated async highlight: runs Shiki once per uncached key and notifies all subscribers.
const requestHighlightCode = (
  code: string,
  language: string,
  callback: (result: TokenizedCode) => void,
): (() => void) => {
  const normalizedLanguage = normalizeCodeLanguage(language);
  if (!normalizedLanguage) return () => {};
  const tokensCacheKey = getTokensCacheKey(code, normalizedLanguage);

  const cached = tokensCache.get(tokensCacheKey);
  if (cached) {
    callback(cached.value);
    return () => {};
  }

  let bucket = subscribers.get(tokensCacheKey);
  if (!bucket) {
    bucket = new Set();
    subscribers.set(tokensCacheKey, bucket);
  }
  bucket.add(callback);

  if (!inFlightHighlights.has(tokensCacheKey)) {
    inFlightHighlights.add(tokensCacheKey);
    getHighlighter(normalizedLanguage)
      .then(highlighter => {
        const availableLangs = highlighter.getLoadedLanguages();
        const langToUse = availableLangs.includes(normalizedLanguage) ? normalizedLanguage : 'text';

        const result = highlighter.codeToTokens(code, {
          lang: langToUse,
          themes: {
            dark: 'zhiyuan',
            light: 'zhiyuan',
          },
        });

        const tokenized: TokenizedCode = {
          bg: result.bg ?? 'transparent',
          fg: result.fg ?? 'inherit',
          tokens: result.tokens,
        };

        cacheTokens(tokensCacheKey, tokenized, code.length);
        inFlightHighlights.delete(tokensCacheKey);

        const subs = subscribers.get(tokensCacheKey);
        if (subs) {
          for (const sub of subs) {
            sub(tokenized);
          }
          subscribers.delete(tokensCacheKey);
        }
      })
      .catch(error => {
        console.error('Failed to highlight code:', error);
        inFlightHighlights.delete(tokensCacheKey);
        subscribers.delete(tokensCacheKey);
      });
  }

  return () => {
    const current = subscribers.get(tokensCacheKey);
    if (!current) return;
    current.delete(callback);
    if (current.size === 0) {
      subscribers.delete(tokensCacheKey);
    }
  };
};

const CodeBlockBody = memo(
  ({
    tokenized,
    showLineNumbers,
    compact = false,
    className,
  }: {
    tokenized: TokenizedCode;
    showLineNumbers: boolean;
    compact?: boolean;
    className?: string;
  }) => {
    const preStyle = useMemo(
      () => ({
        backgroundColor: tokenized.bg,
        color: tokenized.fg,
      }),
      [tokenized.bg, tokenized.fg],
    );

    const keyedLines = useMemo(() => addKeysToTokens(tokenized.tokens), [tokenized.tokens]);

    return (
      <pre
        className={cn(
          'dark:bg-(--shiki-dark-bg)! dark:text-(--shiki-dark)! m-0',
          compact ? 'p-3 text-xs leading-[1.6]' : 'p-4 text-sm',
          className,
        )}
        style={preStyle}
      >
        <code
          className={cn(
            'font-mono',
            compact ? 'text-xs leading-[1.6]' : 'text-sm',
            showLineNumbers && '[counter-increment:line_0] [counter-reset:line]',
          )}
        >
          {keyedLines.map(keyedLine => (
            <LineSpan key={keyedLine.key} keyedLine={keyedLine} showLineNumbers={showLineNumbers} />
          ))}
        </code>
      </pre>
    );
  },
  (prevProps, nextProps) =>
    prevProps.tokenized === nextProps.tokenized &&
    prevProps.showLineNumbers === nextProps.showLineNumbers &&
    prevProps.compact === nextProps.compact &&
    prevProps.className === nextProps.className,
);

CodeBlockBody.displayName = 'CodeBlockBody';

const CodeBlockContainer = ({
  className,
  language,
  style,
  ...props
}: HTMLAttributes<HTMLDivElement> & { language: string }) => (
  <div
    className={cn(
      'group relative w-full overflow-hidden rounded-lg border bg-background text-foreground',
      className,
    )}
    data-language={language}
    style={{
      containIntrinsicSize: 'auto 200px',
      contentVisibility: 'auto',
      ...style,
    }}
    {...props}
  />
);

export const CodeBlockHeader = ({
  children,
  className,
  showDivider = true,
  surface = CodeBlockHeaderSurface.Default,
  ...props
}: HTMLAttributes<HTMLDivElement> & {
  showDivider?: boolean;
  surface?: CodeBlockHeaderSurface;
}) => (
  <div
    className={cn(
      'flex items-center justify-between px-3 py-2 text-muted-foreground text-xs',
      surface === CodeBlockHeaderSurface.Seamless
        ? 'bg-(--zy-syntax-shiki-background)'
        : 'bg-muted/80',
      showDivider && 'border-b',
      className,
    )}
    {...props}
  >
    {children}
  </div>
);

export const CodeBlockTitle = ({
  children,
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) => (
  <div className={cn('flex items-center gap-2', className)} {...props}>
    {children}
  </div>
);

export const CodeBlockActions = ({
  children,
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) => (
  <div className={cn('-my-1 -mr-1 flex items-center gap-2', className)} {...props}>
    {children}
  </div>
);

const CodeBlockContent = ({
  code,
  language,
  showLineNumbers = false,
  skipHighlight = false,
  compact = false,
}: {
  code: string;
  language: string;
  showLineNumbers?: boolean;
  skipHighlight?: boolean;
  compact?: boolean;
}) => {
  // Memoized raw tokens for immediate display
  const rawTokens = useMemo(() => createRawTokens(code), [code]);

  // Synchronous cache lookup — pure read, never starts async Shiki work during render
  const cachedTokens = useMemo(
    () => (skipHighlight ? null : getCachedTokens(code, language)),
    [code, language, skipHighlight],
  );
  const syncTokens = cachedTokens ?? rawTokens;

  // Async highlighting result (populated after shiki loads)
  const [asyncTokens, setAsyncTokens] = useState<TokenizedCode | null>(null);
  const asyncKeyRef = useRef({ code, language });

  // Invalidate stale async tokens synchronously during render
  if (asyncKeyRef.current.code !== code || asyncKeyRef.current.language !== language) {
    asyncKeyRef.current = { code, language };
    setAsyncTokens(null);
  }

  useEffect(() => {
    if (skipHighlight || cachedTokens) return;
    let cancelled = false;

    const unsubscribe = requestHighlightCode(code, language, result => {
      if (!cancelled) {
        setAsyncTokens(result);
      }
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [code, language, skipHighlight, cachedTokens]);

  const tokenized = skipHighlight ? rawTokens : (asyncTokens ?? syncTokens);

  return (
    <div className="relative overflow-auto">
      <CodeBlockBody showLineNumbers={showLineNumbers} compact={compact} tokenized={tokenized} />
    </div>
  );
};

export const CodeBlock = ({
  code,
  language,
  showLineNumbers = false,
  skipHighlight = false,
  compact = false,
  className,
  children,
  ...props
}: CodeBlockProps) => {
  const contextValue = useMemo(() => ({ code }), [code]);

  return (
    <CodeBlockContext.Provider value={contextValue}>
      <CodeBlockContainer className={className} language={language} {...props}>
        {children}
        <CodeBlockContent
          code={code}
          language={language}
          showLineNumbers={showLineNumbers}
          skipHighlight={skipHighlight}
          compact={compact}
        />
      </CodeBlockContainer>
    </CodeBlockContext.Provider>
  );
};

export type CodeBlockCopyButtonProps = ComponentProps<typeof Button> & {
  onCopy?: () => void;
  onError?: (error: Error) => void;
  timeout?: number;
};

export const CodeBlockCopyButton = ({
  onCopy,
  onError,
  timeout = 2000,
  children,
  className,
  ...props
}: CodeBlockCopyButtonProps) => {
  const [isCopied, setIsCopied] = useState(false);
  const timeoutRef = useRef<number>(0);
  const { code } = useContext(CodeBlockContext);

  const copyToClipboard = useCallback(async () => {
    if (typeof window === 'undefined' || !navigator?.clipboard?.writeText) {
      onError?.(new Error('Clipboard API not available'));
      return;
    }

    try {
      if (!isCopied) {
        await navigator.clipboard.writeText(code);
        setIsCopied(true);
        onCopy?.();
        timeoutRef.current = window.setTimeout(() => setIsCopied(false), timeout);
      }
    } catch (error) {
      onError?.(error as Error);
    }
  }, [code, onCopy, onError, timeout, isCopied]);

  useEffect(
    () => () => {
      window.clearTimeout(timeoutRef.current);
    },
    [],
  );

  const Icon = isCopied ? CheckIcon : CopyIcon;

  return (
    <Button
      className={cn('shrink-0', className)}
      onClick={copyToClipboard}
      size="icon"
      variant="ghost"
      {...props}
    >
      {children ?? <Icon size={14} />}
    </Button>
  );
};
