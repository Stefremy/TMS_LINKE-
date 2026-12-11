"use client"

import * as React from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { canAccessOpsRoute, type PermissionContext } from "@/lib/auth/permissions"
import { QuotationUnreadBadge } from "@/components/shipments/quotations/QuotationUnreadBadge"
import { SupportRequestBadge } from "@/components/support/SupportRequestBadge"
import { PickupRequestBadge } from "@/components/pickups/PickupRequestBadge"
import { 
  LayoutDashboard, 
  Package, 
  PackagePlus,
  CalendarCheck, 
  CalendarDays,
  AlertTriangle, 
  FileText, 
  BarChart3, 
  Settings,
  ChevronDown,
  Users,
  Receipt,
  Euro,
  Navigation,
  Tags,
  MessageSquare, Headset,
  MessageCircle,
  Mail,
  Gamepad2,
  Brain
} from "lucide-react"

/** A sub-item is active on its own page and on the pages it groups (e.g. Contas Corrente's tabs). */
const subActive = (sub: { href?: string; also?: string[] }, pathname: string) =>
  [sub.href, ...(sub.also || [])].some(href => href && (pathname === href || pathname.startsWith(href + "/")))

type NavItem = {
  title: string
  href: string
  icon: React.ElementType
  badge?: number | string
  subItems?: { title: string; href?: string; isSeparator?: boolean; also?: string[] }[]
}

type NavSection = {
  label: string
  items: NavItem[]
}

const navConfig: NavSection[] = [
  {
    label: "Operação",
    items: [
      { title: "Visão geral", href: "/ops", icon: LayoutDashboard },
      { title: "Novo Envio", href: "/ops/envios/novo", icon: PackagePlus },
      { title: "Envios", href: "/ops/envios", icon: Package },
      { title: "Cotações", href: "/ops/envios/cotacoes", icon: FileText },
      { title: "Tracking & Mapa", href: "/ops/tracking", icon: Navigation },
      { title: "Recolhas", href: "/ops/envios/recolhas", icon: CalendarCheck },
      { title: "Incidências", href: "/ops/incidencias", icon: AlertTriangle },
    ]
  },
  {
    label: "Apps",
    items: [
      { title: "Caixa de Correio", href: "/ops/mail", icon: Mail },
      { title: "Chat da Equipa", href: "/ops/chat", icon: MessageSquare },
      { title: "Calendário", href: "/ops/calendario", icon: CalendarDays },
      { title: "Brain Exercises", href: "/ops/jogos", icon: Brain },
    ]
  },
  {
    label: "Comunicações",
    items: [
      { title: "WhatsApp & SMS", href: "/ops/comunicacoes/whatsapp", icon: MessageSquare },
      { title: "Chat Console WhatsApp", href: "/ops/comunicacoes/chat", icon: MessageCircle },
      { title: "Comunicação clientes", href: "/ops/mensagens", icon: Headset },
    ]
  },
  {
    label: "Gestão",
    items: [
      { 
        title: "Entidades", 
        href: "/ops/entidades", 
        icon: Users,
        subItems: [
          { title: "Clientes", href: "/ops/entidades/clientes" },
          { title: "Destinatários", href: "/ops/entidades/destinatarios" },
          { title: "Pontos Pickup", href: "/ops/entidades/pontos-pickup" },
          { title: "Transportadoras", href: "/ops/entidades/fornecedores" },
          { title: "Colaboradores", href: "/ops/entidades/colaboradores" },
        ]
      },
      { title: "Serviços & Tabelas de Preço", href: "/ops/configuracao/servicos", icon: Tags },
      { 
        title: "Faturação", 
        href: "/ops/faturacao", 
        icon: Receipt,
        subItems: [
          { title: "Contas Corrente", href: "/ops/faturacao/contas-corrente", also: ["/ops/faturacao/clientes", "/ops/faturacao/notas-credito", "/ops/faturacao/indemnizacoes"] },
          { title: "Análise Estatística", href: "/ops/faturacao/estatistica" },
          { title: "Configuração Faturação", href: "/ops/configuracao/faturacao" },
        ]
      },
      { 
        title: "Tesouraria", 
        href: "/ops/tesouraria", 
        icon: Euro,
        subItems: [
          { title: "Reembolsos", href: "/ops/tesouraria/reembolsos" },
          { title: "Reconciliação CTT", href: "/ops/tesouraria/reconciliacao" },
        ]
      },
      { title: "Documentos", href: "/ops/documentos", icon: FileText },
    ]
  },
  {
    label: "Sistema",
    items: [
      { title: "Relatórios", href: "/ops/relatorios", icon: BarChart3 },
      { 
        title: "Configurações", 
        href: "/ops/configuracao/geral", 
        icon: Settings,
        subItems: [
          { title: "Geral", href: "/ops/configuracao/geral" },
          { title: "Mapa de acessos", href: "/ops/configuracao/permissoes" },
          { title: "Faturação & Moloni", href: "/ops/configuracao/faturacao" },
          { title: "Transportadoras & Logótipos", href: "/ops/configuracao/transportadoras" },
          { title: "Webservices Globais", href: "/ops/configuracao/webservices" },
          { title: "Taxas Adicionais", href: "/ops/configuracao/taxas" },
          { title: "Taxa de Combustível", href: "/ops/configuracao/combustivel" },
          { title: "Zonas de Preço", href: "/ops/configuracao/zonas" },
          { title: "Linko (assistente IA)", href: "/ops/configuracao/linko" },
          { title: "Comunicações", isSeparator: true },
          { title: "Email Templates", href: "/ops/configuracao/notificacoes" },
        ]
      },
    ]
  }
]

interface SidebarNavProps {
  access?: PermissionContext
  collapsed?: boolean
  canAccessDocuments?: boolean
  canSendMessages?: boolean
  quotationUnreadCount?: number
  pickupRequestCount?: number
  supportRequestCount?: number
}

export function SidebarNav({ collapsed = false, canAccessDocuments = false, canSendMessages = false, access, quotationUnreadCount = 0, pickupRequestCount = 0, supportRequestCount = 0 }: SidebarNavProps) {
  const pathname = usePathname()
  const visibleNavConfig = React.useMemo(() => navConfig.map((section) => ({
    ...section,
    items: section.items.flatMap((item) => {
      if (!item.subItems) return canAccessOpsRoute(access, item.href)
        && (canAccessDocuments || item.href !== "/ops/documentos")
        && (canSendMessages || item.href !== "/ops/mensagens") ? [item] : []
      const children = item.subItems.filter(sub => sub.isSeparator || sub.href && canAccessOpsRoute(access, sub.href))
      const subItems = children.filter((sub, index) => !sub.isSeparator || children.slice(0, index).some(c => c.href) && children.slice(index + 1).some(c => c.href))
      const first = subItems.find(sub => sub.href)
      return first ? [{ ...item, href: first.href!, subItems }] : []
    }),
  })).filter(section => section.items.length > 0), [canAccessDocuments, canSendMessages, access])
  
  // Track open state of multiple accordions
  const [openItems, setOpenItems] = React.useState<Record<string, boolean>>({})

  // Automatically open accordions if we are on a matching route
  React.useEffect(() => {
    const newOpenItems = { ...openItems }
    let changed = false
    visibleNavConfig.forEach((section) => {
      section.items.forEach((item) => {
        if (item.subItems) {
          const isChildActive = item.subItems.some((sub) => {
             return subActive(sub, pathname)
          })
          if (isChildActive && !newOpenItems[item.title]) {
            newOpenItems[item.title] = true
            changed = true
          }
        }
      })
    })
    if (changed) {
      // Keep the current section expanded when navigation enters one of its routes.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setOpenItems(newOpenItems)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname, visibleNavConfig])

  const toggleItem = (title: string) => {
    setOpenItems(prev => ({
      ...prev,
      [title]: !prev[title]
    }))
  }

  if (collapsed) {
    return (
      <nav className="flex-1 px-2 space-y-3 overflow-y-auto mt-4 pb-8">
        {visibleNavConfig.map((section, idx) => (
          <div key={idx} className="flex flex-col">
            {idx > 0 && <div className="my-2 border-t border-[var(--border-subtle)] mx-1" />}
            <div className="flex flex-col space-y-1">
              {section.items.map((item) => {
                const hasSubItems = item.subItems && item.subItems.length > 0
                const isActive = item.href === "/ops"
                  ? pathname === "/ops"
                  : hasSubItems
                  ? false
                  : pathname.startsWith(item.href)

                const isGroupActive = hasSubItems && item.subItems!.some(sub =>
                  subActive(sub, pathname)
                )

                if (hasSubItems) {
                  return (
                    <div key={item.title} className="relative group flex justify-center">
                      <Link
                        href={item.href}
                        className={`w-10 h-10 flex items-center justify-center rounded-lg transition-colors cursor-pointer ${
                          isGroupActive
                            ? "bg-[var(--surface-muted)] text-[var(--text-primary)] font-semibold"
                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-muted)]"
                        }`}
                      >
                        <item.icon className="w-5 h-5" strokeWidth={1.75} />
                      </Link>

                      {/* Flyout Submenu on Hover */}
                      <div className="absolute left-full top-0 ml-2 z-50 min-w-[190px] bg-[var(--surface-bg)] border border-[var(--border-subtle)] rounded-lg shadow-lg p-1.5 hidden group-hover:block">
                        <div className="px-2.5 py-1 text-[11px] font-bold text-[var(--text-primary)] border-b border-[var(--border-subtle)] mb-1">
                          {item.title}
                        </div>
                        {item.subItems!.map((sub, sIdx) => {
                          if (sub.isSeparator) {
                            return (
                              <div key={`sep-${sIdx}`} className="px-2 py-1.5 mt-2 mb-1 text-[10px] font-bold text-[var(--text-tertiary)] uppercase tracking-wider border-t border-[var(--border-subtle)]">
                                {sub.title}
                              </div>
                            )
                          }
                          const isSubActive = pathname === sub.href || Boolean(sub.also?.includes(pathname))
                          return (
                            <Link
                              key={sub.title}
                              href={sub.href!}
                              prefetch={false}
                              className={`block py-1.5 px-2 rounded-md text-[12px] transition-colors ${
                                isSubActive
                                  ? "text-[var(--text-primary)] font-semibold bg-[var(--surface-muted)]"
                                  : "text-[var(--text-secondary)] font-medium hover:text-[var(--text-primary)] hover:bg-[var(--surface-muted)]"
                              }`}
                            >
                              {sub.title}
                            </Link>
                          )
                        })}
                      </div>
                    </div>
                  )
                }

                return (
                  <div key={item.title} className="relative group flex justify-center">
                    <Link
                      href={item.href}
                      prefetch={false}
                      aria-label={item.href === "/ops/mensagens" && supportRequestCount ? `${item.title}, ${supportRequestCount} pedidos de apoio abertos` : item.href === "/ops/envios/recolhas" && pickupRequestCount ? `${item.title}, ${pickupRequestCount} pedidos pendentes` : item.href === "/ops/envios/cotacoes" && quotationUnreadCount ? `${item.title}, ${quotationUnreadCount} pedidos por ler` : item.title}
                      className={`w-10 h-10 flex items-center justify-center rounded-lg transition-colors relative ${
                        isActive
                          ? "bg-[var(--surface-muted)] text-[var(--text-primary)] font-semibold"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-muted)]"
                      }`}
                    >
                      <item.icon className="w-5 h-5" strokeWidth={1.75} />
                      {item.href === "/ops/mensagens" ? <SupportRequestBadge count={supportRequestCount} className="absolute -right-1 -top-1 ring-2 ring-[var(--surface-bg)]" /> : item.href === "/ops/envios/recolhas" ? <PickupRequestBadge count={pickupRequestCount} className="absolute -right-1 -top-1 ring-2 ring-[var(--surface-bg)]" /> : item.href === "/ops/envios/cotacoes" ? <QuotationUnreadBadge count={quotationUnreadCount} className="absolute -right-1 -top-1 ring-2 ring-[var(--surface-bg)]" /> : item.badge && (
                        <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-amber-500 ring-2 ring-[var(--surface-bg)]" />
                      )}
                    </Link>

                    {/* Tooltip on Hover */}
                    <div className="absolute left-full top-1/2 -translate-y-1/2 ml-2 z-50 px-2 py-1 bg-[var(--text-primary)] text-[var(--surface-bg)] text-[11px] font-medium rounded shadow-md whitespace-nowrap pointer-events-none hidden group-hover:block">
                      {item.title}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        ))}
      </nav>
    )
  }

  return (
    <nav className="flex-1 px-4 space-y-6 overflow-y-auto mt-4 pb-8">
      {visibleNavConfig.map((section, idx) => (
        <div key={idx} className="flex flex-col">
          <h4 className="text-[11px] font-medium text-[var(--text-tertiary)] mb-2 px-2">
            {section.label}
          </h4>
          <div className="flex flex-col space-y-0.5">
            {section.items.map((item) => {
              const hasSubItems = item.subItems && item.subItems.length > 0

              // Exact match for 'Visão geral' (/ops), startsWith for others
              const isActive = item.href === "/ops" 
                ? pathname === "/ops" 
                : hasSubItems 
                ? false // Parent item shouldn't be "active" if it has subitems, we rely on isGroupActive below
                : pathname.startsWith(item.href)

              if (hasSubItems) {
                const isOpen = openItems[item.title] || false
                const isGroupActive = item.subItems!.some(sub => 
                  subActive(sub, pathname)
                )

                return (
                  <div key={item.title} className="flex flex-col space-y-0.5">
                    <button
                      type="button"
                      onClick={() => toggleItem(item.title)}
                      className={`flex items-center justify-between px-2 py-1.5 rounded-md text-[13px] transition-colors group cursor-pointer w-full text-left ${
                        isGroupActive 
                          ? "text-[var(--accent)] font-semibold" 
                          : "text-[var(--text-secondary)] font-medium hover:text-[var(--text-primary)] hover:bg-[var(--surface-muted)]"
                      }`}
                    >
                      <div className="flex items-center gap-2.5">
                        <item.icon 
                          className={`w-[18px] h-[18px] ${
                            isGroupActive ? "text-[var(--accent)]" : "text-[var(--text-tertiary)] group-hover:text-[var(--text-secondary)]"
                          }`} 
                          strokeWidth={1.75}
                        />
                        {item.title}
                      </div>
                      <ChevronDown 
                        className={`w-3.5 h-3.5 text-[var(--text-tertiary)] transition-transform duration-200 ${
                          isOpen ? "rotate-180 text-[var(--text-secondary)]" : ""
                        }`} 
                      />
                    </button>

                    {/* Sub Items */}
                    {isOpen && (
                      <div className="flex flex-col space-y-0.5 pl-6 pr-1 mt-0.5 mb-1.5 border-l-2 border-[var(--border-subtle)] ml-4">
                        {item.subItems!.map((sub, sIdx) => {
                          if (sub.isSeparator) {
                            return (
                              <div key={`sep-exp-${sIdx}`} className="px-2 py-1.5 mt-2 mb-1 text-[10px] font-bold text-[var(--text-tertiary)] uppercase tracking-wider border-t border-[var(--border-subtle)]">
                                {sub.title}
                              </div>
                            )
                          }
                          const isSubActive = pathname === sub.href || Boolean(sub.also?.includes(pathname))
                          return (
                            <Link
                              key={sub.title}
                              href={sub.href!}
                              prefetch={false}
                              className={`block py-1.5 px-2 rounded-md text-[12px] transition-colors ${
                                isSubActive
                                  ? "text-[var(--text-primary)] font-semibold bg-[var(--surface-muted)]"
                                  : "text-[var(--text-secondary)] font-medium hover:text-[var(--text-primary)] hover:bg-[var(--surface-muted)]"
                              }`}
                            >
                              {sub.title}
                            </Link>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )
              }

              return (
                <Link 
                  key={item.title}
                  href={item.href} 
                  prefetch={false}
                  className={`flex items-center justify-between px-2 py-1.5 rounded-md text-[13px] transition-colors group ${
                    isActive 
                      ? "text-[var(--accent)] font-semibold" 
                      : "text-[var(--text-secondary)] font-medium hover:text-[var(--text-primary)] hover:bg-[var(--surface-muted)]"
                  }`}
                >
                  <div className="flex items-center gap-2.5">
                    <item.icon 
                      className={`w-[18px] h-[18px] ${
                        isActive ? "text-[var(--accent)]" : "text-[var(--text-tertiary)] group-hover:text-[var(--text-secondary)]"
                      }`} 
                      strokeWidth={1.75}
                    />
                    {item.title}
                  </div>
                  {item.href === "/ops/mensagens" ? <SupportRequestBadge count={supportRequestCount} /> : item.href === "/ops/envios/recolhas" ? <PickupRequestBadge count={pickupRequestCount} /> : item.href === "/ops/envios/cotacoes" ? <QuotationUnreadBadge count={quotationUnreadCount} /> : item.badge && (
                    <span className="bg-[#FEF3C7] text-[#D97706] text-[10px] font-bold px-1.5 py-0.5 rounded flex items-center justify-center">
                      {item.badge}
                    </span>
                  )}
                </Link>
              )
            })}
          </div>
        </div>
      ))}
    </nav>
  )
}
