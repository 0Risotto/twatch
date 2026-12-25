import { Loader2 } from 'lucide-react'
import { type HTMLMotionProps, m } from 'motion/react'

import { cn } from '@/lib/cn'
import { springs } from '@/lib/motion'

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'glass'
type Size = 'sm' | 'md' | 'lg'

const variants: Record<Variant, string> = {
  primary: 'btn-primary',
  secondary: 'btn-secondary',
  ghost: 'btn-ghost',
  danger: 'btn-danger',
  glass: 'glass text-fg hover:border-border-strong',
}

const sizes: Record<Size, string> = {
  sm: 'h-9 px-3.5 text-xs rounded-[10px]',
  md: 'h-10 px-4 text-sm rounded-[10px]',
  lg: 'h-12 px-6 text-[15px] rounded-[12px]',
}

interface ButtonProps extends Omit<HTMLMotionProps<'button'>, 'children'> {
  variant?: Variant
  size?: Size
  loading?: boolean
  children?: React.ReactNode
}

export function Button({
  variant = 'secondary',
  size = 'md',
  loading = false,
  className,
  children,
  disabled,
  ...rest
}: ButtonProps) {
  return (
    <m.button
      type="button"
      whileTap={{ scale: 0.97 }}
      transition={springs.snappy}
      className={cn('btn', variants[variant], sizes[size], className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading && <Loader2 className="size-4 animate-spin" aria-hidden />}
      {children}
    </m.button>
  )
}

interface IconButtonProps extends Omit<HTMLMotionProps<'button'>, 'children'> {
  label: string
  children: React.ReactNode
  variant?: Variant
  size?: 'sm' | 'md'
}

export function IconButton({
  label,
  children,
  variant = 'ghost',
  size = 'md',
  className,
  ...rest
}: IconButtonProps) {
  return (
    <m.button
      type="button"
      aria-label={label}
      title={label}
      whileTap={{ scale: 0.94 }}
      className={cn(
        'btn !px-0',
        variants[variant],
        size === 'sm' ? 'size-9 rounded-[10px]' : 'size-10 rounded-[10px]',
        className,
      )}
      {...rest}
    >
      {children}
    </m.button>
  )
}
