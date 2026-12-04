export const AppWindowStoreKey = {
  State: 'app_window_state',
} as const;

export const AppZoomAction = {
  In: 'in',
  Out: 'out',
  Reset: 'reset',
} as const;

export type AppZoomAction = (typeof AppZoomAction)[keyof typeof AppZoomAction];

export const DEFAULT_APP_WINDOW_WIDTH = 1280;
export const DEFAULT_APP_WINDOW_HEIGHT = 800;
// Sized to fit 14" 1080p@150% work areas (1280x672) and 50/50 split-screen (640px wide).
export const MIN_APP_WINDOW_WIDTH = 640;
export const MIN_APP_WINDOW_HEIGHT = 540;

export const DEFAULT_APP_ZOOM_FACTOR = 1;
export const MIN_APP_ZOOM_FACTOR = 0.8;
export const MAX_APP_ZOOM_FACTOR = 1.3;
export const APP_ZOOM_STEP = 0.1;

const DEFAULT_WINDOW_SCREEN_MARGIN = 24;

export type WindowRectangle = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type AppWindowState = {
  x?: number;
  y?: number;
  width: number;
  height: number;
  isMaximized?: boolean;
  zoomFactor?: number;
};

export type ResolvedAppWindowState = WindowRectangle & {
  isMaximized: boolean;
  zoomFactor: number;
};

const FALLBACK_WORK_AREA: WindowRectangle = {
  x: 0,
  y: 0,
  width: DEFAULT_APP_WINDOW_WIDTH,
  height: DEFAULT_APP_WINDOW_HEIGHT,
};

const toFiniteNumber = (value: unknown): number | undefined => {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
};

const clamp = (value: number, min: number, max: number): number => {
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
};

export const normalizeAppZoomFactor = (value: unknown): number => {
  const numeric = toFiniteNumber(value);
  if (numeric === undefined) return DEFAULT_APP_ZOOM_FACTOR;
  return Math.round(clamp(numeric, MIN_APP_ZOOM_FACTOR, MAX_APP_ZOOM_FACTOR) * 100) / 100;
};

export const stepAppZoomFactor = (current: number, action: AppZoomAction): number => {
  if (action === AppZoomAction.Reset) return DEFAULT_APP_ZOOM_FACTOR;
  const base = normalizeAppZoomFactor(current);
  const delta = action === AppZoomAction.In ? APP_ZOOM_STEP : -APP_ZOOM_STEP;
  return normalizeAppZoomFactor(base + delta);
};

export const resolveAppZoomAction = (input: {
  type: string;
  key: string;
  code: string;
  control: boolean;
  meta: boolean;
  alt: boolean;
  shift: boolean;
}): AppZoomAction | null => {
  if (input.type !== 'keyDown' || !(input.control || input.meta) || input.alt) return null;
  if (
    input.key === '+' ||
    input.key === '=' ||
    input.code === 'Equal' ||
    input.code === 'NumpadAdd'
  ) {
    return AppZoomAction.In;
  }
  if (
    input.key === '-' ||
    input.key === '_' ||
    input.code === 'Minus' ||
    input.code === 'NumpadSubtract'
  ) {
    return AppZoomAction.Out;
  }
  if (!input.shift && (input.key === '0' || input.code === 'Digit0' || input.code === 'Numpad0')) {
    return AppZoomAction.Reset;
  }
  return null;
};

const normalizeWorkAreas = (workAreas: WindowRectangle[]): WindowRectangle[] => {
  const normalized = workAreas
    .map(area => ({
      x: Math.round(area.x),
      y: Math.round(area.y),
      width: Math.round(area.width),
      height: Math.round(area.height),
    }))
    .filter(area => area.width > 0 && area.height > 0);

  return normalized.length > 0 ? normalized : [FALLBACK_WORK_AREA];
};

export const normalizeAppWindowState = (value: unknown): AppWindowState | undefined => {
  if (!value || typeof value !== 'object') return undefined;

  const candidate = value as Record<string, unknown>;
  const width = toFiniteNumber(candidate.width);
  const height = toFiniteNumber(candidate.height);
  if (!width || !height || width <= 0 || height <= 0) return undefined;

  const x = toFiniteNumber(candidate.x);
  const y = toFiniteNumber(candidate.y);
  const zoomFactor = toFiniteNumber(candidate.zoomFactor);

  return {
    ...(x === undefined ? {} : { x: Math.round(x) }),
    ...(y === undefined ? {} : { y: Math.round(y) }),
    width: Math.round(width),
    height: Math.round(height),
    isMaximized: candidate.isMaximized === true,
    ...(zoomFactor === undefined ? {} : { zoomFactor: normalizeAppZoomFactor(zoomFactor) }),
  };
};

const centerBounds = (
  size: { width: number; height: number },
  workArea: WindowRectangle,
): WindowRectangle => ({
  x: workArea.x + Math.round((workArea.width - size.width) / 2),
  y: workArea.y + Math.round((workArea.height - size.height) / 2),
  width: size.width,
  height: size.height,
});

const resolveDefaultBounds = (workArea: WindowRectangle): WindowRectangle => {
  const effectiveMinWidth = Math.min(MIN_APP_WINDOW_WIDTH, workArea.width);
  const effectiveMinHeight = Math.min(MIN_APP_WINDOW_HEIGHT, workArea.height);
  const maxWidth = Math.min(
    workArea.width,
    Math.max(effectiveMinWidth, workArea.width - DEFAULT_WINDOW_SCREEN_MARGIN * 2),
  );
  const maxHeight = Math.min(
    workArea.height,
    Math.max(effectiveMinHeight, workArea.height - DEFAULT_WINDOW_SCREEN_MARGIN * 2),
  );

  // Clamp axes independently so short 16:9 laptop displays keep generous horizontal width.
  const size = {
    width: clamp(DEFAULT_APP_WINDOW_WIDTH, effectiveMinWidth, maxWidth),
    height: clamp(DEFAULT_APP_WINDOW_HEIGHT, effectiveMinHeight, maxHeight),
  };

  return centerBounds(size, workArea);
};

const containsPoint = (area: WindowRectangle, point: { x: number; y: number }): boolean =>
  point.x >= area.x &&
  point.x <= area.x + area.width &&
  point.y >= area.y &&
  point.y <= area.y + area.height;

const intersects = (a: WindowRectangle, b: WindowRectangle): boolean =>
  a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

const selectWorkArea = (stored: AppWindowState, workAreas: WindowRectangle[]): WindowRectangle => {
  if (typeof stored.x === 'number' && typeof stored.y === 'number') {
    const storedBounds = {
      x: stored.x,
      y: stored.y,
      width: stored.width,
      height: stored.height,
    };
    const center = {
      x: stored.x + stored.width / 2,
      y: stored.y + stored.height / 2,
    };

    return (
      workAreas.find(area => containsPoint(area, center)) ??
      workAreas.find(area => intersects(area, storedBounds)) ??
      workAreas[0]
    );
  }

  return workAreas[0];
};

const fitStoredBounds = (stored: AppWindowState, workArea: WindowRectangle): WindowRectangle => {
  const effectiveMinWidth = Math.min(MIN_APP_WINDOW_WIDTH, workArea.width);
  const effectiveMinHeight = Math.min(MIN_APP_WINDOW_HEIGHT, workArea.height);
  const originalBounds = {
    x: stored.x ?? workArea.x,
    y: stored.y ?? workArea.y,
    width: Math.max(effectiveMinWidth, Math.round(stored.width)),
    height: Math.max(effectiveMinHeight, Math.round(stored.height)),
  };
  const maxWidth = Math.min(
    workArea.width,
    Math.max(effectiveMinWidth, workArea.width - DEFAULT_WINDOW_SCREEN_MARGIN * 2),
  );
  const maxHeight = Math.min(
    workArea.height,
    Math.max(effectiveMinHeight, workArea.height - DEFAULT_WINDOW_SCREEN_MARGIN * 2),
  );
  const scale = Math.min(1, maxWidth / originalBounds.width, maxHeight / originalBounds.height);
  const width = clamp(Math.round(originalBounds.width * scale), effectiveMinWidth, workArea.width);
  const height = clamp(
    Math.round(originalBounds.height * scale),
    effectiveMinHeight,
    workArea.height,
  );
  const fallback = centerBounds({ width, height }, workArea);
  const hasVisiblePosition =
    typeof stored.x === 'number' &&
    typeof stored.y === 'number' &&
    intersects(originalBounds, workArea);
  const x = clamp(
    Math.round(hasVisiblePosition ? (stored.x ?? fallback.x) : fallback.x),
    workArea.x,
    workArea.x + Math.max(0, workArea.width - width),
  );
  const y = clamp(
    Math.round(hasVisiblePosition ? (stored.y ?? fallback.y) : fallback.y),
    workArea.y,
    workArea.y + Math.max(0, workArea.height - height),
  );

  return { x, y, width, height };
};

export const resolveInitialAppWindowState = (
  storedValue: unknown,
  workAreas: WindowRectangle[],
): ResolvedAppWindowState => {
  const normalizedWorkAreas = normalizeWorkAreas(workAreas);
  const stored = normalizeAppWindowState(storedValue);

  if (!stored) {
    return {
      ...resolveDefaultBounds(normalizedWorkAreas[0]),
      isMaximized: false,
      zoomFactor: DEFAULT_APP_ZOOM_FACTOR,
    };
  }

  return {
    ...fitStoredBounds(stored, selectWorkArea(stored, normalizedWorkAreas)),
    isMaximized: stored.isMaximized === true,
    zoomFactor: normalizeAppZoomFactor(stored.zoomFactor),
  };
};
