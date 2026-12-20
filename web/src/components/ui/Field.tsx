import { forwardRef } from 'react'

import * as SwitchPrimitive from '@radix-ui/react-switch'

import { cn } from '@/lib/cn'

import { type SelectOption, ToolbarSelect } from './ToolbarSelect'

export function Label({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        'text-xs font-semibold uppercase tracking-[0.08em] text-[var(--muted)]',
        className,
      )}
    >
      {children}
    </span>
  )
}

interface TextInputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  icon?: React.ReactNode
  error?: string
}

export const TextInput = forwardRef<HTMLInputElement, TextInputProps>(function TextInput(
  { icon, error, className, ...props },
  ref,
) {
  return (
    <div className="w-full">
      <div className="relative">
        {icon && (
          <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--muted)]">
            {icon}
          </span>
        )}
        <input ref={ref} className={cn('input', icon && 'pl-9', className)} {...props} />
      </div>
      {error && <p className="mt-1.5 text-xs text-[var(--danger)]">{error}</p>}
    </div>
  )
})

interface SelectProps {
  value: string
  onChange: (value: string) => void
  options: SelectOption[]
  ariaLabel: string
  placeholder?: string
  disabled?: boolean
  className?: string
}

export function Select({
  value,
  onChange,
  options,
  ariaLabel,
  placeholder,
  disabled,
  className,
}: SelectProps) {
  return (
    <ToolbarSelect
      variant="field"
      value={value}
      onChange={onChange}
      options={options}
      ariaLabel={ariaLabel}
      placeholder={placeholder}
      disabled={disabled}
      className={className}
      align="start"
      menuClassName="w-full"
    />
  )
}

interface SwitchProps {
  checked: boolean
  onChange: (checked: boolean) => void
  label: string
  description?: React.ReactNode
  disabled?: boolean
}

export function Switch({ checked, onChange, label, description, disabled }: SwitchProps) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-4">
      <span>
        <span className="block text-sm font-medium text-[var(--fg)]">{label}</span>
        {description && (
          <span className="mt-1 block text-[13px] leading-relaxed text-[var(--muted)]">
            {description}
          </span>
        )}
      </span>
      <SwitchPrimitive.Root
        checked={checked}
        onCheckedChange={onChange}
        disabled={disabled}
        className={cn(
          'relative h-6 w-10 shrink-0 rounded-full border transition-colors',
          checked
            ? 'border-[var(--accent)] bg-[var(--accent)]'
            : 'border-[var(--border-strong)] bg-[var(--surface-3)]',
        )}
      >
        <SwitchPrimitive.Thumb
          className={cn(
            'block size-4 rounded-full bg-white shadow transition-transform',
            checked ? 'translate-x-[18px]' : 'translate-x-[3px]',
          )}
        />
      </SwitchPrimitive.Root>
    </label>
  )
}

export function Field({
  label,
  hint,
  children,
  className,
}: {
  label: string
  hint?: React.ReactNode
  children: React.ReactNode
  className?: string
}) {
  return (
    <div className={cn('space-y-2', className)}>
      <Label>{label}</Label>
      {children}
      {hint && <p className="text-xs leading-relaxed text-[var(--muted)]">{hint}</p>}
    </div>
  )
}
