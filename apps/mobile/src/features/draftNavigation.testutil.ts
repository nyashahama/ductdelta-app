type Action = { type: string; source?: string };
type Notify = (event: { data: { action: Action } }) => void;

export const back = { type: 'GO_BACK', source: 'close' };
export const dispatch = jest.fn();
let notify: Notify | undefined;
let blocked = false;

const navigation = {
  dispatch,
  addListener(event: string, listener: Notify) {
    if (event === 'removePrevented') notify = listener;
    return () => { if (notify === listener) notify = undefined; };
  },
};

const allow = () => { blocked = false; };
export const routerHooks = {
  useNavigation: () => navigation,
  usePreventRemove(active: boolean) {
    blocked = active;
    return allow;
  },
};

export function isBlocked() {
  return blocked;
}

export function reportBlockedBack() {
  notify?.({ data: { action: back } });
}
