import * as React from "react"
import Link from "next/link"
import { LogOut, HelpCircle } from "lucide-react"

import { ClientImpersonationBanner, ClientProfileSidebar } from "./ClientImpersonationBanner"
import { ClientBreadcrumb, ClientSidebarNav, ClientTopHeaderAction } from "./ClientSidebarNav"
import { Toaster } from "@/components/ui/toaster"
import { ConfirmDialogHost } from "@/components/ui/confirm-dialog"
import type { requirePortalStore } from "@/lib/client-portal/access"
import { ClientChatBubble } from "./ClientChatBubble"
import { LinkoAssistant } from "./LinkoAssistant"
import { ClientScopeProvider } from "./ClientScope"
import { ClientAnnouncements } from "./ClientAnnouncements"
import { ClientMessagesProvider } from "./ClientMessages"
import { ClientMobileNav } from "./ClientMobileNav"
import { ClientBrandLogo } from "./ClientBrandLogo"
import { ClientSupportCard } from "./ClientSupportRequest"
import { DashboardBackdrop } from "@/app/ops/components/DashboardBackdrop"
import backdropStyles from "@/app/ops/components/DashboardBackdrop.module.css"
import sidebarStyles from "@/app/ops/components/SidebarPattern.module.css"

export function ClientPortalShell({ children, store, isSuspended = false, accessStatus = "active" }: {
  children: React.ReactNode
  store: Awaited<ReturnType<typeof requirePortalStore>>
  isSuspended?: boolean
  accessStatus?: "active" | "suspended" | "blocked"
}) {
  const { client, isEmployee, basePath } = store
  // No Suspense around the menus: each would hydrate on its own, and one hydrating after a click sees the new address over the old HTML.
  return (
    <ClientScopeProvider key={client.id} value={{ client, isEmployee, basePath, isSuspended, accessStatus }}>
    <ClientMessagesProvider>
    <div className="tms-shell bg-[var(--canvas-bg)] flex flex-col text-[var(--text-primary)]">
      {/* Top Admin Impersonation Bar */}
      <ClientImpersonationBanner />

      {/* Mobile Topbar, Drawer & Bottom Navigation */}
      <ClientMobileNav />

      <div className="tms-workspace flex-1 flex flex-col min-w-0">
        {/* Desktop Sidebar with Ops Route & Hub SVG Pattern */}
        <aside className={`tms-desktop-only tms-sidebar ${sidebarStyles.pattern} relative w-60 bg-[var(--surface-bg)] border-r border-[var(--border-subtle)] flex flex-col shrink-0 select-none`}>
          
          {/* Logo Area */}
          <div className="pt-7 pb-5 px-5">
            <div className="flex flex-col">
              <ClientBrandLogo width={100} height={30} preload centered />
              <span className="text-[var(--text-tertiary)] text-xs font-semibold tracking-wider mt-2 uppercase">Portal do Cliente</span>
            </div>
          </div>

          {/* Profile Selector */}
          <ClientProfileSidebar />
        
          {/* Client Navigation */}
          <ClientSidebarNav />
        
          {/* Footer actions */}
          <div className="p-3 space-y-3 mt-auto">
            <ClientSupportCard />
            {isEmployee ? (
              <Link href="/ops/entidades/clientes" className="flex items-center gap-2 px-3 py-1.5 text-xs font-medium text-[var(--text-tertiary)] hover:text-[var(--text-primary)]">
                <LogOut className="w-3.5 h-3.5" />
                <span>Sair para o TMS</span>
              </Link>
            ) : (
              <form action="/api/auth/logout" method="post">
                <button type="submit" className="flex items-center gap-2 px-3 py-1.5 text-xs font-medium text-[var(--text-tertiary)] hover:text-[var(--text-primary)]">
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Terminar sessão</span>
                </button>
              </form>
            )}
          </div>
        </aside>

        {/* Main Content Area */}
        <div className="flex-1 flex flex-col min-w-0">
          {/* Desktop Topbar / Header */}
          <header className="tms-desktop-only h-12 items-center justify-between px-5 sm:px-6 shrink-0 border-b border-[var(--border-subtle)] bg-[var(--surface-bg)]">
            <ClientBreadcrumb />
            
            <ClientTopHeaderAction />
          </header>

          <ClientAnnouncements />
          {/* Page Content with Visão Geral Backdrop */}
          <main className={`tms-main flex-1 bg-[var(--canvas-bg)] ${backdropStyles.dashboard} relative min-h-0`}>
            <DashboardBackdrop />
            {children}
          </main>
        </div>
      </div>
      <Toaster />
      <ConfirmDialogHost />
      <LinkoAssistant />
      <ClientChatBubble />
    </div>
    </ClientMessagesProvider>
    </ClientScopeProvider>
  )
}
