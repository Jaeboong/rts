type Child = Node | string | null | false | undefined;

export interface ElOptions {
  readonly className?: string;
  readonly attrs?: Readonly<Record<string, string | boolean | undefined>>;
  readonly onClick?: () => void;
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  opts: ElOptions = {},
  ...children: readonly Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (opts.className) node.className = opts.className;
  for (const [name, value] of Object.entries(opts.attrs ?? {})) {
    if (value === undefined || value === false) continue;
    node.setAttribute(name, value === true ? '' : value);
  }
  const onClick = opts.onClick;
  if (onClick) node.addEventListener('click', () => onClick());
  for (const c of children) {
    if (c === null || c === false || c === undefined) continue;
    node.append(c);
  }
  return node;
}

// A radio-like card button. role=radio + aria-checked gives screen readers and
// keyboard users the same semantics as a native radio group.
export function choice(
  className: string,
  checked: boolean,
  focusKey: string,
  onSelect: () => void,
  disabled: boolean,
  ...children: readonly Child[]
): HTMLButtonElement {
  return el(
    'button',
    {
      className,
      attrs: {
        type: 'button',
        role: 'radio',
        'aria-checked': checked ? 'true' : 'false',
        'data-focus': focusKey,
        disabled,
      },
      onClick: onSelect,
    },
    ...children,
  );
}
