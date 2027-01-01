import {
  cloneElement,
  Component,
  createContext,
  createElement,
  useEffect,
  useReducer,
  type ComponentType,
  type ReactElement,
  type ReactNode,
} from "react";

/*
 * The router of Steam's Big Picture Mode with Decky's hook in it, for tests
 * of a page that stays open. React Router's classes: the router hands its
 * location down a context, and the switch clones the route that matches out
 * of its list. Decky (`processList` in decky-loader's router-hook.tsx in
 * 3.3.1, hooks/router.tsx in 4.0.0) changes that list in place whenever a
 * patch comes or goes, and hands back the same elements. So the open page
 * stays as it is until something makes the switch draw again. Then the page
 * mounts anew, because Decky gives a patched route a new component type each
 * time it goes through the list.
 */

/** An element as Steam's production React makes it: React's development build freezes it, and patches write to it. */
export function steamElement(
  type: unknown,
  props: Record<string, unknown>,
  ...children: ReactNode[]
): ReactElement {
  const element = createElement(type as ComponentType, props);
  const kids =
    children.length > 1 ? { children } : children.length ? { children: children[0] } : {};
  return { ...element, props: { ...props, ...kids } } as ReactElement;
}

type RouteProps = { path: string; children: ReactElement };
type Patch = (route: RouteProps) => RouteProps;
type Location = { path: string | null };

const RouterContext = createContext<Location>({ path: null });

class Router extends Component<{ children: ReactNode }, { location: Location }> {
  override state = { location: { path: null } as Location };
  override render() {
    return (
      <RouterContext.Provider value={{ ...this.state.location }}>
        {this.props.children}
      </RouterContext.Provider>
    );
  }
}

/** How often the switch has drawn. */
let draws = 0;

class Switch extends Component<{ children: ReactElement<RouteProps>[] }> {
  override render() {
    return (
      <RouterContext.Consumer>
        {({ path }) => {
          draws++;
          const match = this.props.children.find((route) => route.props.path === path);
          return match ? cloneElement(match) : null;
        }}
      </RouterContext.Consumer>
    );
  }
}

const Route = ({ children }: RouteProps) => children;

/** Steam's router with one route, whose page is `page`, a `steamElement`. */
export function createSteamRouter(path: string, page: ReactElement) {
  const patches = new Set<Patch>();
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  const routes = [steamElement(Route, { path }, page)] as ReactElement<RouteProps>[];
  const steams = steamElement(Switch, { children: routes });
  let router: Router | null = null;

  function processList() {
    let children = page;
    for (const patch of patches) {
      const type = children.type as ComponentType;
      const copy = {
        ...children,
        props: { ...(children.props as object) },
        // Decky wraps Steam's component once, in a function of its own.
        type: children === page ? (props: object) => createElement(type, props) : type,
      } as ReactElement;
      children = patch({ path, children: copy }).children;
    }
    routes[0]!.props.children = children;
  }

  function DeckyWrapper() {
    const [, update] = useReducer((count: number) => count + 1, 0);
    useEffect(() => {
      listeners.add(update);
      return () => void listeners.delete(update);
    }, []);
    processList();
    return steams;
  }

  return {
    draws: () => draws,
    element: (
      <Router ref={(instance) => void (router = instance)}>
        <DeckyWrapper />
      </Router>
    ),
    /** Decky's `routerHook`. */
    routerHook: {
      addPatch: (_path: string, patch: Patch) => (patches.add(patch), notify(), patch),
      removePatch: (_path: string, patch: Patch) => (patches.delete(patch), notify()),
    },
    /** Open the route's page, or leave it. */
    go: (open: boolean) => router?.setState({ location: { path: open ? path : null } }),
    /** Steam draws the route it is on again. */
    redraw: () => router?.setState(({ location }) => ({ location: { ...location } })),
  };
}
