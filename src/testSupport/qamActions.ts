/**
 * A QAM view's actions in the order a player meets them, as `deckyUiStub`
 * renders them: each button by its text, each `Field` row with an action
 * (A runs it) by its label.
 */
export function qamActions(container: ParentNode): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>("button, [data-action]")];
}

/** An action's name: a button's text, a row's label. */
export function actionName(action: HTMLElement): string {
  return action.matches("button")
    ? (action.textContent ?? "")
    : (action.querySelector(":scope > b")?.textContent ?? "");
}

/** The names of a view's actions, in order. */
export const qamActionNames = (container: ParentNode): string[] =>
  qamActions(container).map(actionName);

/** The action named `name`; throws when there is none. */
export function qamAction(container: ParentNode, name: string): HTMLElement {
  const found = qamActions(container).find((a) => actionName(a) === name);
  if (!found)
    throw new Error(`no action "${name}" in ${JSON.stringify(qamActionNames(container))}`);
  return found;
}
