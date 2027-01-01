import { Component, createElement, forwardRef, type ReactNode } from "react";

/*
 * Steam's private Play button, shaped like the Deck's (ADR 0016,
 * docs/ui/device-notes.md §8.4e): an exported forwardRef wrapper renders a
 * mobx observer class, whose prototype render locks each instance's own
 * render on first render.
 */

export interface SteamOverview {
  appid: number;
  BIsSelectedClientLocal: () => boolean;
}

/** The Play button's CSS module, each class named as its key. */
export const steamPlayClassNames = (): Record<string, string> =>
  Object.fromEntries(
    [
      "PlayButtonContainer",
      "PlayButton",
      "ButtonChild",
      "HasRemoteText",
      "ShowingStreaming",
      "ButtonText",
      "ButtonRemoteText",
      "StreamingSelector",
      "StreamingContextMenuItem",
      "CheckContainer",
      "StreamingTargetLabel",
    ].map((key) => [key, key]),
  );

/** Decky's `getReactInstance` (its module reads `window` on import): the DOM node's fiber. */
export const getReactInstance = (node: object) =>
  (node as Record<string, unknown>)[
    Object.keys(node).find((key) => key.startsWith("__reactFiber")) ?? ""
  ];

const Label = (p: { text: string; remoteText?: ReactNode; showThrobber: boolean }) => (
  <div className="ButtonText">{p.remoteText ?? p.text}</div>
);
const Selector = (p: { overview: unknown; onClick?: (event: unknown) => void }) => (
  <button className="StreamingSelector" aria-label="Play from…" onClick={p.onClick} />
);

interface PlayProps {
  overview: SteamOverview;
  navigator?: unknown;
  instance?: unknown;
}
export interface SteamMenuEvent {
  stopPropagation(): void;
  preventDefault(): void;
}

/**
 * Steam's Play button class; `showMenu` is what its `ShowStreamingMenu` does,
 * `onMount` what Steam does as the button appears.
 */
export function createSteamPlay(
  showMenu: (event: SteamMenuEvent) => void = () => {},
  onMount: () => void = () => {},
) {
  class SteamPlayButton extends Component<PlayProps> {
    componentDidMount() {
      onMount();
    }
    ShowStreamingMenu(event: SteamMenuEvent) {
      showMenu(event);
    }
    GetTextForRemoteClientAction() {
      return "";
    }
    // mobx-react's installer: the instance's own render, locked on first render.
    render(): ReactNode {
      Object.defineProperty(this, "render", {
        configurable: false,
        writable: false,
        value: () => (
          <div className="PlayButtonContainer Green ShowingStreaming">
            {[
              <button key="play" className="PlayButton ButtonChild Focusable">
                {[
                  <svg key="icon" data-icon="play" />,
                  <Label key="label" text="Play" showThrobber={false} />,
                ]}
              </button>,
              <Selector key="selector" overview={this.props.overview} onClick={() => {}} />,
            ]}
          </div>
        ),
      });
      return this.render();
    }
  }
  // Steam's wrapper adds `navigator` and `instance`; the patch finds it by those props.
  const SteamPlayWrapper = forwardRef<unknown, { overview: SteamOverview }>(
    function PlayWrapper(props, ref) {
      return createElement(SteamPlayButton, { ...props, navigator: null, instance: ref });
    },
  );
  return { SteamPlayButton, SteamPlayWrapper };
}
