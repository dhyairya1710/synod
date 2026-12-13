import type { ComponentProps } from 'react';

// Keep native form submission, keyboard behavior and refs. Screen-specific
// selectors can move focus treatment to a containing label or composer.
export function ActionButton({ className = '', ...props }: ComponentProps<'button'>) {
  return (
    <button
      title={props['aria-label']}
      {...props}
      className={`focus-visible:outline-2 focus-visible:outline-(--synod-accent) enabled:hover:bg-(--synod-surface-hover) enabled:active:opacity-80 disabled:cursor-not-allowed disabled:opacity-60 ${className}`}
    />
  );
}

export function InputField({ className = '', 'aria-label': label, ...props }: ComponentProps<'input'>) {
  return (
    <input
      {...props}
      aria-label={label}
      className={`focus-visible:outline-2 enabled:hover:border-(--synod-line) active:caret-(--synod-text) disabled:cursor-not-allowed disabled:opacity-60 ${className}`}
    />
  );
}

export function MultilineField({
  className = '',
  'aria-label': label,
  ...props
}: ComponentProps<'textarea'>) {
  return (
    <textarea
      {...props}
      aria-label={label}
      className={`focus-visible:outline-2 enabled:hover:border-(--synod-line) active:caret-(--synod-text) disabled:cursor-not-allowed disabled:opacity-60 ${className}`}
    />
  );
}

export function SelectField({ className = '', 'aria-label': label, ...props }: ComponentProps<'select'>) {
  return (
    <select
      {...props}
      aria-label={label}
      className={`focus-visible:outline-2 enabled:hover:border-(--synod-line) enabled:active:bg-(--synod-surface-hover) disabled:cursor-not-allowed disabled:opacity-60 ${className}`}
    />
  );
}
