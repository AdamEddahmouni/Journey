// This file is a classic script on purpose: it emits no module syntax, so it
// runs from a file:// page without Chromium's module loading restrictions.
// Types are shared through import type expressions instead of imports.

type JourneyApi = import('../preload.js').JourneyApi;
type PendingConfirmation = import('../confirm.js').PendingConfirmation;

interface JourneyWindow extends Window {
  journey: JourneyApi;
}

const journey = (window as Window as JourneyWindow).journey;

function required<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (element === null) {
    throw new Error(`Renderer is missing the required element: ${selector}`);
  }
  return element;
}

const statusElement = required<HTMLElement>('#status');
const confirmationsElement = required<HTMLElement>('#confirmations');
const stopElement = required<HTMLButtonElement>('#stop');

function summarizeAction(action: unknown): string {
  if (typeof action === 'string') {
    return action;
  }

  if (action !== null && typeof action === 'object') {
    const record = action as Record<string, unknown>;
    for (const key of ['type', 'kind', 'name', 'action', 'description']) {
      const value = record[key];
      if (typeof value === 'string' && value.length > 0) {
        return value;
      }
    }

    try {
      return JSON.stringify(action) ?? String(action);
    } catch {
      return String(action);
    }
  }

  return String(action);
}

function createButton(label: string, className: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = label;
  button.addEventListener('click', onClick);
  return button;
}

function renderConfirmation(confirmation: PendingConfirmation): HTMLElement {
  const card = document.createElement('article');
  card.className = 'card';
  card.dataset.confirmationId = confirmation.id;

  const action = document.createElement('p');
  action.className = 'card__action';
  action.textContent = summarizeAction(confirmation.action);

  const reasons = document.createElement('ul');
  reasons.className = 'card__reasons';
  for (const reason of confirmation.reasons) {
    const item = document.createElement('li');
    item.textContent = reason;
    reasons.append(item);
  }

  const actions = document.createElement('div');
  actions.className = 'card__actions';
  actions.append(
    createButton('Deny', 'button button--deny', () => {
      journey.respond(confirmation.id, false);
    }),
    createButton('Allow', 'button button--allow', () => {
      journey.respond(confirmation.id, true);
    }),
  );

  card.append(action, reasons, actions);
  return card;
}

function renderPending(pending: PendingConfirmation[]): void {
  confirmationsElement.replaceChildren(...pending.map(renderConfirmation));
}

journey.onStatus((caption) => {
  statusElement.textContent = caption;
});

journey.onConfirm(renderPending);

stopElement.addEventListener('click', () => {
  journey.stop();
});

const surface = new URLSearchParams(window.location.search).get('surface') ?? 'overlay';
document.body.dataset.surface = surface;
