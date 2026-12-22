import { Component, createContext, useContext, useMemo, useSyncExternalStore, type CSSProperties, type ReactElement, type ReactNode } from 'react';
import type { Size } from '../core/geometry';
import { NormalizeError } from '../core/normalize/shared';
import { DEFAULT_TARGET, resolveTargetSize } from '../core/target';
import { resolveTheme } from '../core/theme';
import type { RenderTarget } from '../core/types/options';
import type { ThemeRef } from '../core/types/theme';
import type { RefusalFinding } from '../core/schema/refusals';
import { BoardplotThemeContext } from './themeContext';
import { checkedIdPrefix, IdPrefixContext } from './idPrefix';
import { noSubscription, PROBE_STYLE, type useContainerSize, type ContainerSizeOptions } from './useContainerSize';
import { LayoutRefusal } from './SizePlaceholder';
import { useIsomorphicLayoutEffect } from './useIsomorphicLayoutEffect';
import { useDeferredRevision } from './deferredCore';
import { layoutRefusal } from '../core/emptyData';
import type { RefusedLayout } from '../core/types/scene';

/** Per-type components also accept a width in pixels as a number. */
export type PerTypeSizeOptions = Omit<ContainerSizeOptions, 'size' | 'fallbackSize'> & {
  size?: ContainerSizeOptions['size'] | number;
  fallbackSize?: ContainerSizeOptions['fallbackSize'] | number;
};

export function asSize(size: PerTypeSizeOptions['size']): ContainerSizeOptions['size'] {
  return typeof size === 'number' ? { width: size } : size;
}

type FrameProps = PerTypeSizeOptions & { className?: string; style?: CSSProperties; target?: RenderTarget; title?: unknown; theme?: ThemeRef };

/** Use the same dimensions for a drawing and the card that replaces it on failure. */
export function useChartFrame<P extends FrameProps>(
  props: P,
  Draw: (props: Omit<P, 'size' | 'fallbackSize' | 'className' | 'style'> & ContainerSizeOptions) => ReactElement,
  background?: 'theme' | 'transparent',
  fixedSize?: boolean,
): ReactElement {
  const { className, style, size, fallbackSize, ...rest } = props;
  const normalized = useMemo(() => asSize(size), [size]);
  const fallback = useMemo(() => asSize(fallbackSize) as ContainerSizeOptions['fallbackSize'], [fallbackSize]);
  const chart = <RefusalBoundary watch={props} size={normalized} fallbackSize={fallback} target={props.target} theme={props.theme} title={props.title} background={background} fixedSize={fixedSize}>
    <Draw {...rest} size={normalized} fallbackSize={fallback} />
  </RefusalBoundary>;
  return className !== undefined || style !== undefined ? <div className={className} style={style}>{chart}</div> : chart;
}

/** A filling container measures the host height with its first child. */
export function chartContainer(
  content: ReactElement, measured: ReturnType<typeof useContainerSize>, fit: ContainerSizeOptions['fit'],
  idPrefix?: string, style = measured.wrapperStyle,
): ReactElement {
  const body = fit === undefined ? content : <div ref={measured.wrapperRef} data-bp-container={fit} style={style}>
    {measured.probed && <div data-bp-probe="" aria-hidden="true" style={PROBE_STYLE} />}
    {content}
  </div>;
  return idPrefix === undefined ? body : <IdPrefixContext.Provider value={checkedIdPrefix(idPrefix)}>{body}</IdPrefixContext.Provider>;
}

function findingOf(error: NormalizeError): RefusalFinding {
  return {
    code: error.code, message: error.message, path: error.path,
    ...(error.suggest ? { suggest: error.suggest } : {}),
    ...(error.fix ? { fix: error.fix } : {}),
  };
}

/** The frame a refusal card takes when a chart prop broke the layout: the asked size, or the default when the size itself is the bad prop. */
function frameSize(size: Parameters<typeof resolveTargetSize>[1], target: RenderTarget | undefined): Size | undefined {
  try { return resolveTargetSize(target ?? DEFAULT_TARGET, size).sizePx; } catch { return undefined; }
}

/**
 * A chart prop the engine cannot draw (a theme name that does not exist, a size
 * written as text, a geo pack that is not registered, an axis bound that is not a
 * number) throws a NormalizeError while the chart renders. The CLI turns that error
 * into a refusal; here it draws the refusal card, so one bad chart does not unmount
 * the host's React root. Any other error keeps travelling up to the host. The card
 * goes when the chart gets new props or inherited settings.
 */
type BoundaryProps = { watch: unknown; inherited: unknown; fallback: Fallback; size?: Size; children: ReactNode };
class Boundary extends Component<
  BoundaryProps,
  { watch: unknown; inherited: unknown; failed?: { error: unknown } }
> {
  override state: { watch: unknown; inherited: unknown; failed?: { error: unknown } } = { watch: this.props.watch, inherited: this.props.inherited };
  /** Raised when a hydrated card hands over: the chart mounts afresh after it. */
  mount = 0;
  /** The engine fault the host last heard of. */
  declare told?: string;

  /**
   * The host hears of an engine fault (`chart-failed`) as of a refusal, once: new props draw the chart again, and the
   * same fault again stays quiet, so a host that stores the refusal in state does not loop.
   */
  override componentDidCatch(error: unknown) {
    (error as { tell?: (boundary: Boundary) => void }).tell?.(this);
  }

  static getDerivedStateFromError(error: unknown) {
    return { failed: { error } };
  }

  static getDerivedStateFromProps({ watch, inherited }: { watch: unknown; inherited: unknown }, state: { watch: unknown; inherited: unknown }) {
    return watch === state.watch && inherited === state.inherited ? null : { watch, inherited, failed: undefined };
  }

  override render(): ReactNode {
    const { failed } = this.state;
    if (!failed) return <BoundaryContext.Provider key={this.mount} value={this}>{this.props.children}</BoundaryContext.Provider>;
    const { error } = failed;
    if (!(error instanceof NormalizeError)) throw error;
    return this.props.fallback(findingOf(error));
  }
}

/** The refusal card with this finding. */
type Fallback = (finding: RefusalFinding) => ReactNode;
const BoundaryContext = createContext<Boundary>(undefined!);


/**
 * Draws a chart. On the server, where React has no error boundary, and in the hydration of that markup, an engine
 * refusal (a NormalizeError) the chart throws draws its card instead. In the browser it goes to the boundary, as it
 * always did. Any other error of the engine becomes one card that names the chart type, `chart-failed`: it can come
 * from a value the type's schema refuses or from a fault of the engine, so the card does not say which. The error
 * stays its cause, which the console shows.
 */
export function useCard<P>(draw: (props: P) => ReactElement, props: P, type: string): ReactElement {
  // React reads the server snapshot only on the server and in hydration. Both snapshots are false, so a chart renders no
  // extra time after hydration.
  let server = false;
  useSyncExternalStore(noSubscription, () => false, () => (server = true, false));
  try {
    return draw(props);
  } catch (error) {
    // A throw the API documents (a prepared result that does not match, an idPrefix that breaks an id) carries `host`:
    // it goes on up to the host.
    if ((error as { host?: 1 })?.host) throw error;
    // A render that threw is dropped in the browser. This one mounts (a server pass or hydration), so it may call
    // hooks past the ones the chart called before it threw.
    const refused: NormalizeError = error instanceof NormalizeError ? error
      : Object.assign(new NormalizeError('chart-failed', '', `The ${type} chart could not be drawn.`), {
        cause: error,
        tell(boundary: Boundary) {
          const { watch, size = { width: 0, height: 0 } } = boundary.props;
          if (boundary.told !== (boundary.told = String(error))) (watch as { onRefused?: (result: RefusedLayout) => void }).onRefused?.(layoutRefusal(type, type, size, refused));
        },
      });
    if (!server) throw refused;
    const boundary = useContext(BoundaryContext);
    // Once hydrated, the boundary holds the card, as if the chart had thrown in the browser: the chart mounts afresh
    // after it, also when new props reach the boundary in the same update.
    useIsomorphicLayoutEffect(() => {
      // React logs an error the boundary caught; a card from the server it never saw.
      if (refused !== error) console.error(refused);
      boundary.mount++;
      boundary.setState({ failed: { error: refused } });
      boundary.componentDidCatch(refused);
    }, []);
    return boundary.props.fallback(findingOf(refused)) as ReactElement;
  }
}

export function RefusalBoundary({ watch, children, size, fallbackSize, target, theme, background, title, fixedSize }: {
  watch: unknown;
  children: ReactNode;
  title?: unknown;
  fixedSize?: boolean;
  size?: ContainerSizeOptions['size'];
  fallbackSize?: ContainerSizeOptions['fallbackSize'];
  target?: RenderTarget;
  theme?: ThemeRef;
  background?: 'theme' | 'transparent';
}) {
  const inherited = useContext(BoardplotThemeContext);
  // A theme patch is judged once the theme checks are here (`core/deferred`).
  const revision = useDeferredRevision();
  const finding = useMemo(() => {
    try {
      // The strict check the public boundary runs: width and height must be finite and above zero.
      resolveTargetSize(target ?? inherited?.target ?? DEFAULT_TARGET, size === 'container' ? fallbackSize : size);
    } catch (error) {
      if (error instanceof NormalizeError) return findingOf(error);
    }
    if (theme !== undefined) {
      try {
        resolveTheme(theme);
      } catch (error) {
        if (error instanceof NormalizeError) return findingOf(error);
      }
    }
    if (background !== undefined && background !== 'theme' && background !== 'transparent') {
      return {
        code: 'invalid-option', path: 'options.background',
        message: "background must be 'theme' or 'transparent'.",
        suggest: 'Use background theme, or transparent to leave the canvas out.',
      };
    }
    return undefined;
  }, [size, fallbackSize, target, inherited?.target, theme, background, revision]);
  // The card takes the asked size, or the default when the size itself is the bad prop.
  const frame = { fixedSize, theme, size: frameSize(size === 'container' ? fallbackSize : size, target), options: typeof title === 'string' ? { title } : {} };
  const fallback: Fallback = (finding) => <LayoutRefusal {...frame} refusals={[finding]} />;
  return finding ? fallback(finding) : <Boundary watch={watch} fallback={fallback} size={frame.size} inherited={inherited}>{children}</Boundary>;
}
