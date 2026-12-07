"use client"

import { useEffect, useState } from "react"
import { Toaster as Sonner, type ToasterProps } from "sonner"
import { CircleCheckIcon, InfoIcon, TriangleAlertIcon, OctagonXIcon, Loader2Icon } from "lucide-react"
import { useI18n } from "@/i18n"

// sonner's screen-reader labels default to English ("Notifications", "Close toast"): they follow the page's language.
const Toaster = ({ ...props }: ToasterProps) => {
  const { t } = useI18n()
  const [theme, setTheme] = useState<'light'|'dark'>(() => document.documentElement.classList.contains('dark') ? 'dark' : 'light')
  useEffect(() => { const update = () => setTheme(document.documentElement.classList.contains('dark') ? 'dark' : 'light'); window.addEventListener('openfatture-theme', update); return () => window.removeEventListener('openfatture-theme', update) }, [])

  return (
    <Sonner
      theme={theme as ToasterProps["theme"]}
      className="toaster group"
      icons={{
        success: (
          <CircleCheckIcon className="size-4" />
        ),
        info: (
          <InfoIcon className="size-4" />
        ),
        warning: (
          <TriangleAlertIcon className="size-4" />
        ),
        error: (
          <OctagonXIcon className="size-4" />
        ),
        loading: (
          <Loader2Icon className="size-4 animate-spin" />
        ),
      }}
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--border-radius": "var(--radius)",
        } as React.CSSProperties
      }
      containerAriaLabel={t("common.notifications")}
      toastOptions={{
        classNames: {
          toast: "cn-toast",
        },
        closeButtonAriaLabel: t("common.closeNotification"),
      }}
      {...props}
    />
  )
}

export { Toaster }
