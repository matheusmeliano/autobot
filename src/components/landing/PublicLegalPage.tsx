import Link from "next/link";
import {
  ArrowLeft,
  BadgeCheck,
  CalendarCheck2,
  Mail,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { Logo } from "@/components/ui/Logo";

type LegalSection = {
  title: string;
  body: string;
};

type PublicLegalPageProps = {
  badge: string;
  title: string;
  description: string;
  updatedAt: string;
  sections: LegalSection[];
  highlights: string[];
  mode: "terms" | "privacy";
};

function Container({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto w-full max-w-6xl px-4 sm:px-6 lg:px-8">{children}</div>;
}

export function PublicLegalPage({
  badge,
  title,
  description,
  updatedAt,
  sections,
  highlights,
}: PublicLegalPageProps) {
  return (
    <div className="app-theme min-h-screen overflow-hidden bg-[var(--app-bg)] text-[var(--app-fg)]" data-theme="light">
      <header className="sticky top-0 z-40 border-b border-[var(--app-border)] bg-[var(--app-bg-soft)] backdrop-blur-xl">
        <Container>
          <div className="flex h-20 items-center justify-between gap-4">
            <Link href="/" className="inline-flex items-center gap-2 rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-4 py-2 text-sm font-semibold text-[var(--app-text-85)]">
              <Logo />
              AutoBot
            </Link>
            <Link href="/" className="inline-flex items-center gap-2 rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-4 py-2 text-sm font-semibold text-[var(--app-text-70)] hover:bg-[var(--app-hover)]">
              <ArrowLeft className="h-4 w-4" />
              Voltar
            </Link>
          </div>
        </Container>
      </header>

      <main className="relative py-12 sm:py-16">
        <Container>
          <div className="relative grid gap-6 lg:grid-cols-[minmax(0,0.78fr)_minmax(0,1.22fr)]">
            <aside className="lg:sticky lg:top-28 lg:self-start">
              <div className="rounded-[32px] border border-[var(--app-border)] bg-[var(--app-solid-surface)] p-6 sm:p-7">
                <span className="inline-flex items-center gap-2 rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-3 py-1.5 text-[11px] font-bold uppercase tracking-[0.12em] text-[var(--app-accent-text)]">
                  <Sparkles className="h-3.5 w-3.5" />
                  {badge}
                </span>

                <div className="mt-5 flex items-end justify-between gap-4">
                  <div className="flex items-center gap-2 rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-3 py-2">
                    <CalendarCheck2 className="h-4 w-4 text-[var(--app-text-50)]" />
                    <span className="text-xs font-semibold text-[var(--app-text-65)]">
                      Atualizado em {updatedAt}
                    </span>
                  </div>
                </div>

                <h1 className="mt-5 text-balance text-3xl font-semibold tracking-tight text-[var(--app-text-85)] sm:text-4xl">
                  {title}
                </h1>
                <p className="mt-3 text-sm leading-6 text-[var(--app-text-60)]">{description}</p>
              </div>

              <div className="mt-4 rounded-[28px] border border-[var(--app-border)] bg-[var(--app-solid-surface)] p-5">
                <div className="flex items-center gap-2 text-sm font-semibold text-[var(--app-text-85)]">
                  <ShieldCheck className="h-4 w-4 text-[var(--app-text-50)]" />
                  Resumo rápido
                </div>
                <div className="mt-4 space-y-3">
                  {highlights.map((item) => (
                    <div key={item} className="flex gap-2 text-sm leading-5 text-[var(--app-text-60)]">
                      <BadgeCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#ea580c]" />
                      {item}
                    </div>
                  ))}
                </div>
              </div>
            </aside>

            <section className="rounded-[32px] border border-[var(--app-border)] bg-[var(--app-solid-surface)] p-5 sm:p-7">
              <div className="grid gap-4">
                {sections.map((section, index) => (
                  <article
                    key={section.title}
                    className="rounded-[24px] border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] p-5"
                  >
                    <div className="flex items-start gap-3">
                      <div className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-[#ea580c] text-sm font-black !text-white">
                        {index + 1}
                      </div>
                      <div>
                        <h2 className="text-base font-semibold text-[var(--app-text-85)]">{section.title}</h2>
                        <p className="mt-2 text-sm leading-6 text-[var(--app-text-60)]">{section.body}</p>
                      </div>
                    </div>
                  </article>
                ))}
              </div>

              <div className="mt-5 rounded-[24px] border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] p-5">
                <div className="flex items-center gap-2 text-sm font-semibold text-[var(--app-text-85)]">
                  <Mail className="h-4 w-4 text-[var(--app-text-50)]" />
                  Dúvidas ou solicitações
                </div>
                <p className="mt-2 text-sm leading-6 text-[var(--app-text-60)]">
                  Entre em contato pelo e-mail{" "}
                  <span className="font-semibold text-[var(--app-text-85)]">
                    heybrotherscolaboradores@gmail.com
                  </span>
                  . Vamos ajudar com orientações sobre sua conta, dados ou uso da plataforma.
                </p>
              </div>
            </section>
          </div>
        </Container>
      </main>
    </div>
  );
}
