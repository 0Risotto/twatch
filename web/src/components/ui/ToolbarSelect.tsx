import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'

import { Check, ChevronDown } from 'lucide-react'
import { m } from 'motion/react'

import { cn } from '@/lib/cn'

export interface SelectOption {
  value: string
  label: string
  description?: string
  icon?: ReactNode
}

interface ToolbarSelectProps {
  value: string
  onChange: (value: string) => void
  options: SelectOption[]
  ariaLabel: string
  placeholder?: string
  disabled?: boolean
  className?: string
  menuClassName?: string
  align?: 'start' | 'end'
  variant?: 'toolbar' | 'field'
}

interface MenuRect {
  top: number
  left: number
  width: number
  maxHeight: number
}

/**
 * Custom accessible select used across toolbars and forms. Native `<select>`
 * popups are OS-rendered and break the app's visual language, so this renders
 * its own listbox while keeping combobox/listbox semantics and keyboard support.
 */
export function ToolbarSelect({
  value,
  onChange,
  options,
  ariaLabel,
  placeholder = 'Select…',
  disabled = false,
  className,
  menuClassName,
  align = 'start',
  variant = 'toolbar',
}: ToolbarSelectProps) {
  const listboxId = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const typeahead = useRef('')
  const typeaheadTimer = useRef(0)
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const [menuRect, setMenuRect] = useState<MenuRect | null>(null)
  const selectedIndex = options.findIndex(option => option.value === value)
  const selected = selectedIndex >= 0 ? options[selectedIndex] : null
  const optionId = (index: number) => `${listboxId}-option-${index}`
  const field = variant === 'field'

  const updateMenuRect = useCallback(() => {
    const trigger = triggerRef.current
    if (!trigger) return
    const rect = trigger.getBoundingClientRect()
    const estimatedHeight = Math.min(options.length * 38 + 14, 304)
    const width = field ? rect.width : Math.max(rect.width, 208)
    const spaceBelow = window.innerHeight - rect.bottom - 10
    const spaceAbove = rect.top - 10
    const openUp = estimatedHeight > spaceBelow && spaceAbove > spaceBelow
    const menuHeight = Math.min(estimatedHeight, Math.max(140, openUp ? spaceAbove : spaceBelow))
    const top = openUp ? Math.max(8, rect.top - menuHeight - 6) : rect.bottom + 6
    let left = align === 'end' ? rect.right - width : rect.left
    left = Math.max(8, Math.min(left, window.innerWidth - width - 8))
    setMenuRect({
      top,
      left,
      width,
      maxHeight: Math.max(140, openUp ? spaceAbove - 6 : spaceBelow - 6),
    })
  }, [align, field, options.length])

  useLayoutEffect(() => {
    if (!open) {
      setMenuRect(null)
      return
    }
    updateMenuRect()
    window.addEventListener('resize', updateMenuRect)
    window.addEventListener('scroll', updateMenuRect, true)
    return () => {
      window.removeEventListener('resize', updateMenuRect)
      window.removeEventListener('scroll', updateMenuRect, true)
    }
  }, [open, updateMenuRect])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (target && (triggerRef.current?.contains(target) || menuRef.current?.contains(target))) {
        return
      }
      setOpen(false)
    }
    window.addEventListener('pointerdown', onPointerDown)
    return () => window.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  useEffect(
    () => () => {
      window.clearTimeout(typeaheadTimer.current)
    },
    [],
  )

  const focusOption = (index: number) => {
    if (options.length === 0) return
    let next = ((index % options.length) + options.length) % options.length
    for (let attempts = 0; attempts < options.length; attempts += 1) {
      if (options[next]?.value !== undefined) break
      next = (next + 1) % options.length
    }
    setActiveIndex(next)
  }

  const openMenu = (index?: number) => {
    if (disabled || options.length === 0) return
    setActiveIndex(index ?? (selectedIndex >= 0 ? selectedIndex : 0))
    setOpen(true)
  }

  const selectOption = (index: number) => {
    const option = options[index]
    if (!option) return
    onChange(option.value)
    setOpen(false)
    triggerRef.current?.focus()
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault()
        if (!open) openMenu()
        else focusOption(activeIndex + 1)
        break
      case 'ArrowUp':
        event.preventDefault()
        if (!open) openMenu()
        else focusOption(activeIndex - 1)
        break
      case 'Home':
        if (open) {
          event.preventDefault()
          focusOption(0)
        }
        break
      case 'End':
        if (open) {
          event.preventDefault()
          focusOption(options.length - 1)
        }
        break
      case 'Enter':
      case ' ':
        event.preventDefault()
        if (open) selectOption(activeIndex)
        else openMenu()
        break
      case 'Escape':
        if (open) {
          event.preventDefault()
          event.stopPropagation()
          setOpen(false)
        }
        break
      case 'Tab':
        if (open) setOpen(false)
        break
      default:
        if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
          typeahead.current += event.key.toLowerCase()
          window.clearTimeout(typeaheadTimer.current)
          typeaheadTimer.current = window.setTimeout(() => {
            typeahead.current = ''
          }, 600)
          const needle = typeahead.current
          const base = open ? activeIndex : selectedIndex
          let next = -1
          for (let offset = 1; offset <= options.length; offset += 1) {
            const index = (base + offset + options.length) % options.length
            if (options[index]?.label.toLowerCase().startsWith(needle)) {
              next = index
              break
            }
          }
          if (next >= 0) {
            event.preventDefault()
            setActiveIndex(next)
            setOpen(true)
          }
        }
        break
    }
  }

  const triggerClass = field
    ? 'input flex cursor-pointer items-center justify-between gap-3 text-left'
    : 'inline-flex h-9 items-center justify-between gap-2 rounded-[10px] border border-[var(--border-soft)] bg-[color-mix(in_srgb,var(--surface)_78%,var(--bg))] px-3 text-[12px] font-medium text-[var(--fg)] shadow-[inset_0_1px_0_color-mix(in_srgb,var(--fg)_5%,transparent)] transition-[border-color,background-color,box-shadow,color] duration-150 hover:border-[var(--border-strong)] hover:bg-[var(--surface)] focus-visible:border-[var(--accent)] focus-visible:shadow-[0_0_0_3px_var(--accent-soft)] focus-visible:outline-none data-[state=open]:border-[var(--accent)] data-[state=open]:bg-[var(--surface)] data-[state=open]:shadow-[0_0_0_3px_var(--accent-soft)]'

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-activedescendant={open ? optionId(activeIndex) : undefined}
        data-state={open ? 'open' : 'closed'}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openMenu())}
        onKeyDown={onKeyDown}
        className={cn(
          triggerClass,
          field ? 'font-normal' : 'shrink-0',
          disabled && 'cursor-not-allowed opacity-50',
          className,
        )}
      >
        <span className="flex min-w-0 items-center gap-2">
          {selected?.icon}
          <span className="truncate">{selected?.label ?? placeholder}</span>
        </span>
        <ChevronDown
          className={cn(
            'size-3.5 shrink-0 text-[var(--muted)] transition-[transform,color] duration-200',
            open && 'rotate-180 text-[var(--accent)]',
          )}
          aria-hidden
        />
      </button>

      {open &&
        menuRect &&
        createPortal(
          <m.div
            ref={menuRef}
            initial={{ opacity: 0, y: -4, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
            style={{
              position: 'fixed',
              top: menuRect.top,
              left: menuRect.left,
              width: menuRect.width,
              maxHeight: menuRect.maxHeight,
              zIndex: 90,
            }}
            className={cn(
              'glass-strong pointer-events-auto flex flex-col overflow-hidden rounded-[12px] p-1.5',
              menuClassName,
            )}
          >
            <ul
              id={listboxId}
              role="listbox"
              aria-label={ariaLabel}
              className="min-h-0 overflow-y-auto overscroll-contain"
            >
              {options.map((option, index) => {
                const active = index === activeIndex
                const isSelected = option.value === value
                return (
                  <li
                    key={option.value}
                    id={optionId(index)}
                    role="option"
                    aria-selected={isSelected}
                    data-active={active || undefined}
                    onPointerDown={event => event.preventDefault()}
                    onPointerMove={() => {
                      if (activeIndex !== index) setActiveIndex(index)
                    }}
                    onClick={() => selectOption(index)}
                    className={cn(
                      'flex cursor-pointer select-none items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-[12.5px] transition-colors',
                      active
                        ? 'bg-[var(--surface-2)] text-[var(--fg)]'
                        : 'text-[var(--muted-strong)]',
                      isSelected && 'font-semibold text-[var(--fg)]',
                    )}
                  >
                    {option.icon && (
                      <span className="grid size-4 shrink-0 place-items-center text-[var(--muted)]">
                        {option.icon}
                      </span>
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{option.label}</span>
                      {option.description && (
                        <span className="mt-0.5 block truncate text-[11px] font-normal text-[var(--muted)]">
                          {option.description}
                        </span>
                      )}
                    </span>
                    <Check
                      className={cn(
                        'size-3.5 shrink-0 text-[var(--accent)] transition-opacity',
                        isSelected ? 'opacity-100' : 'opacity-0',
                      )}
                      strokeWidth={2.5}
                      aria-hidden
                    />
                  </li>
                )
              })}
            </ul>
          </m.div>,
          document.body,
        )}
    </>
  )
}
