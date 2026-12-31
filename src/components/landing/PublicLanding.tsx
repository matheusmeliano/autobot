"use client";

import Link from "next/link";
import { motion } from "framer-motion";
import {
  ArrowRight,
  BadgeCheck,
  BarChart3,
  Bot,
  CalendarClock,
  Check,
  ChevronRight,
  Clock3,
  CreditCard,
  FileText,
  MessageCircle,
  PanelsTopLeft,
  Radar,
  ShieldCheck,
  Sparkles,
  Workflow,
  Zap,
} from "lucide-react";
import { Logo } from "@/components/ui/Logo";

const metrics = [
  { label: "Contatos organizados", value: "1.248", tone: "bg-[#ea580c]" },
  { label: "Automações ativas", value: "37", tone: "bg-[#2563eb]" },
  { label: "Tarefas no prazo", value: "94%", tone: "bg-[#16a34a]" },
];

const features = [
  {
    title: "Atendimento centralizado",
    description: "Converse, acompanhe registros e mantenha o histórico do contato em uma rotina clara para a equipe.",
    icon: MessageCircle,
  },
  {
    title: "Agenda e recorrência",
    description: "Organize compromissos únicos ou recorrentes, com horários, responsáveis e próximas ações visíveis.",
    icon: CalendarClock,
  },
  {
    title: "Automações configuráveis",
    description: "Padronize mensagens, lembretes e tarefas para reduzir trabalho manual sem perder o controle.",
    icon: Workflow,
  },
  {
    title: "Indicadores operacionais",
    description: "Veja o andamento da operação com dados simples, filtros úteis e leitura rápida para decisões do dia.",
    icon: BarChart3,
  },
];

const flow = [
  "Entrada do contato",
  "Qualificação automática",
  "Agenda ou tarefa",
  "Acompanhamento",
];

const plans = [
  {
    name: "Básico",
    price: "R$ 149/mês",
    description: "Para começar com organização e automações essenciais.",
    items: ["Conexão operacional", "Até 15 registros", "Templates de mensagens", "Agenda e lembretes"],
  },
  {
    name: "Pro",
    price: "R$ 199/mês",
    description: "Para operações que precisam acompanhar mais volume com clareza.",
    featured: true,
    items: ["Registros ilimitados", "Relatórios completos", "Automações avançadas", "Suporte prioritário"],
  },
  {
    name: "Vitalício",
    price: "R$ 2.490",
    description: "Para quem quer usar o AutoBot sem mensalidades.",
    items: ["Acesso permanente", "Recursos Pro", "Sem mensalidade", "Atualizações do sistema"],
  },
];

function Container({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <div className={`mx-auto w-full max-w-6xl px-4 sm:px-6 lg:px-8 ${className}`}>{children}</div>;
}

function Badge({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-2 rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-3 py-1.5 text-[11px] font-bold uppercase tracking-[0.12em] text-[var(--app-accent-text)]">
      <Sparkles className="h-3.5 w-3.5" />
      {children}
    </span>
  );
}

function SectionHeader({
  eyebrow,
  title,
  description,
}: {
  eyebrow: string;
  title: string;
  description: string;
}) {
  return (
    <div className="mx-auto max-w-2xl text-center">
      <Badge>{eyebrow}</Badge>
      <h2 className="mt-4 text-balance text-3xl font-semibold tracking-tight text-[var(--app-text-85)] sm:text-4xl">
        {title}
      </h2>
      <p className="mt-3 text-sm leading-6 text-[var(--app-text-60)] sm:text-[15px]">{description}</p>
    </div>
  );
}

function Card({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={`rounded-[28px] border border-[var(--app-border)] bg-[var(--app-solid-surface)] ${className}`}>
      {children}
    </div>
  );
}

function FloatingOrbit() {
  return (
    <div className="relative mx-auto aspect-square w-full max-w-[430px]">
      <div className="absolute inset-[74px] rounded-[32px] border border-black/[0.06] bg-white/95 p-2.5 shadow-[0_18px_60px_rgba(15,23,42,0.08)] sm:inset-[92px] sm:rounded-[36px] sm:p-3">
        <div className="flex h-full flex-col items-center justify-center rounded-[24px] bg-[var(--app-solid-surface-2)] px-3 text-center ring-1 ring-black/[0.03] sm:rounded-[28px]">
          <div className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-[rgba(234,88,12,0.10)] text-[#ea580c] ring-1 ring-[#ea580c]/10 sm:h-14 sm:w-14">
            <Bot className="h-6 w-6 sm:h-7 sm:w-7" />
          </div>
          <div className="mt-2 text-sm font-bold text-[var(--app-text-85)] sm:mt-3">AutoBot</div>
          <div className="mt-1 max-w-[170px] text-[11px] leading-4 text-[var(--app-text-55)] sm:max-w-[145px] sm:text-xs sm:leading-5">
            Operação em piloto automático.
          </div>
        </div>
      </div>
      {[
        { icon: MessageCircle, label: "Mensagem", className: "left-2 top-16" },
        { icon: CalendarClock, label: "Agenda", className: "right-0 top-24" },
        { icon: CreditCard, label: "Pagamentos", className: "bottom-20 left-0" },
        { icon: ShieldCheck, label: "Controle", className: "bottom-10 right-8" },
      ].map((item) => {
        const Icon = item.icon;
        return (
          <motion.div
            key={item.label}
            className={`absolute ${item.className} rounded-full border border-black/[0.06] bg-white/95 px-3.5 py-2 shadow-[0_10px_30px_rgba(15,23,42,0.07)] backdrop-blur`}
            animate={{ y: [0, -6, 0] }}
            transition={{ duration: 3.8, repeat: Infinity, ease: "easeInOut" }}
          >
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--app-text-70)]">
              <Icon className="h-3.5 w-3.5 text-[#ea580c]" />
              {item.label}
            </div>
          </motion.div>
        );
      })}
    </div>
  );
}

export function PublicLanding() {
  return (
    <div className="app-theme min-h-screen overflow-hidden bg-[var(--app-bg)] text-[var(--app-fg)]" data-theme="light">
      <header className="sticky top-0 z-40 border-b border-[var(--app-border)] bg-[var(--app-bg-soft)] backdrop-blur-xl">
        <Container>
          <div className="flex h-20 items-center justify-between gap-4">
            <Link href="/" className="inline-flex items-center gap-2 rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-4 py-2 text-sm font-semibold text-[var(--app-text-85)]">
              <Logo />
              AutoBot
            </Link>
            <nav className="hidden items-center gap-6 text-sm font-semibold text-[var(--app-text-60)] md:flex">
              <a href="#funcionalidades" className="hover:text-[var(--app-text-85)]">Funcionalidades</a>
              <a href="#fluxo" className="hover:text-[var(--app-text-85)]">Fluxo</a>
              <a href="#planos" className="hover:text-[var(--app-text-85)]">Planos</a>
            </nav>
            <div className="flex items-center gap-2">
              <Link href="/login" className="hidden rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-4 py-2 text-sm font-semibold text-[var(--app-text-70)] hover:bg-[var(--app-hover)] sm:inline-flex">
                Entrar
              </Link>
              <Link href="/signup" className="inline-flex items-center gap-2 rounded-full bg-[#ea580c] px-4 py-2 text-sm font-semibold !text-white hover:bg-[#c2410c]">
                Começar <ArrowRight className="h-4 w-4" />
              </Link>
            </div>
          </div>
        </Container>
      </header>

      <main>
        <section className="relative pt-12 sm:pt-16 lg:pt-20">
          <Container className="relative">
            <div className="grid items-center gap-10 lg:grid-cols-[minmax(0,1.05fr)_minmax(360px,0.95fr)]">
              <motion.div initial={{ opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.55 }}>
                <Badge>Sistema para operações reais</Badge>
                <h1 className="mt-5 text-balance text-[clamp(2rem,9vw,4.65rem)] font-semibold leading-[1.02] tracking-tight text-[var(--app-text-85)]">
                  Organize sua operação com leveza.
                </h1>
                <p className="mt-5 max-w-2xl text-pretty text-base leading-7 text-[var(--app-text-60)] sm:text-lg">
                  O AutoBot reúne contatos, compromissos, mensagens e rotinas recorrentes em um painel claro para sua equipe trabalhar com mais ritmo e menos retrabalho.
                </p>
                <div className="mt-7 flex flex-col gap-3 sm:flex-row">
                  <Link href="/signup" className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-2xl bg-[#ea580c] px-5 text-sm font-bold !text-white hover:bg-[#c2410c]">
                    Testar gratuitamente <ArrowRight className="h-4 w-4" />
                  </Link>
                  <a href="#funcionalidades" className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-5 text-sm font-bold text-[var(--app-text-70)] hover:bg-[var(--app-hover)]">
                    Ver funcionalidades <ChevronRight className="h-4 w-4" />
                  </a>
                </div>
              </motion.div>
              <motion.div initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.65, delay: 0.08 }}>
                <FloatingOrbit />
              </motion.div>
            </div>

            <div className="mt-10 grid gap-3 sm:grid-cols-3">
              {metrics.map((item) => (
                <Card key={item.label} className="p-4">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="text-2xl font-semibold tracking-tight text-[var(--app-text-85)]">{item.value}</div>
                      <div className="mt-1 text-xs font-medium text-[var(--app-text-55)]">{item.label}</div>
                    </div>
                    <span className={`h-10 w-2 rounded-full ${item.tone}`} />
                  </div>
                </Card>
              ))}
            </div>
          </Container>
        </section>

        <section id="funcionalidades" className="pt-20 sm:pt-28">
          <Container>
            <SectionHeader
              eyebrow="Funcionalidades"
              title="Toda conversa dentro do mesmo fluxo."
              description="Cada recurso foi pensado para deixar a operação mais visual, previsível e simples de acompanhar."
            />
            <div className="mt-10 grid gap-4 md:grid-cols-2">
              {features.map((feature, index) => {
                const Icon = feature.icon;
                return (
                  <motion.div
                    key={feature.title}
                    initial={{ opacity: 0, y: 18 }}
                    whileInView={{ opacity: 1, y: 0 }}
                    viewport={{ once: true, margin: "-80px" }}
                    transition={{ duration: 0.45, delay: index * 0.05 }}
                  >
                    <Card className="group h-full p-5 transition-colors hover:bg-[var(--app-solid-surface-2)]">
                      <div className="flex items-start gap-4">
                        <div className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[rgba(234,88,12,0.12)] text-[#ea580c]">
                          <Icon className="h-5 w-5" />
                        </div>
                        <div>
                          <h3 className="text-lg font-semibold text-[var(--app-text-85)]">{feature.title}</h3>
                          <p className="mt-2 text-sm leading-6 text-[var(--app-text-60)]">{feature.description}</p>
                        </div>
                      </div>
                    </Card>
                  </motion.div>
                );
              })}
            </div>
          </Container>
        </section>

        <section id="fluxo" className="pt-20 sm:pt-28">
          <Container>
            <div className="grid gap-6 lg:grid-cols-[0.9fr_1.1fr]">
              <Card className="p-6 sm:p-8">
                <Badge>Fluxo operacional</Badge>
                <h2 className="mt-4 text-3xl font-semibold tracking-tight text-[var(--app-text-85)] sm:text-4xl">
                  Visualize a jornada antes que ela vire problema.
                </h2>
                <p className="mt-4 text-sm leading-6 text-[var(--app-text-60)]">
                  O painel foi desenhado para mostrar o que chegou, o que precisa de ação e o que já está automatizado.
                </p>
                <div className="mt-6 grid gap-3">
                  {[
                    { icon: Radar, label: "Captação e triagem" },
                    { icon: Clock3, label: "Prazos e horários" },
                    { icon: BadgeCheck, label: "Status e responsáveis" },
                  ].map((item) => {
                    const Icon = item.icon;
                    return (
                      <div key={item.label} className="flex items-center gap-3 rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 py-3">
                        <Icon className="h-5 w-5 text-[#ea580c]" />
                        <span className="text-sm font-semibold text-[var(--app-text-70)]">{item.label}</span>
                      </div>
                    );
                  })}
                </div>
              </Card>

              <Card className="flex flex-col overflow-hidden p-4">
                <div className="flex items-center gap-2.5">
                  <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] text-[var(--app-text-70)]">
                    <PanelsTopLeft className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-[var(--app-text-85)]">Jornada do contato</div>
                    <div className="text-xs text-[var(--app-text-55)]">Da entrada à conclusão, tudo em sequência.</div>
                  </div>
                </div>
                <div className="mt-6 flex flex-1 flex-col justify-between gap-3">
                  {flow.map((item, index) => (
                    <motion.div
                      key={item}
                      className="flex items-center gap-3 rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] p-3"
                      animate={{ x: [0, 5, 0] }}
                      transition={{ duration: 3.5, repeat: Infinity, delay: index * 0.35, ease: "easeInOut" }}
                    >
                      <div className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--app-solid-surface)] text-sm font-black text-[var(--app-text-70)] ring-1 ring-black/[0.04]">
                        {index + 1}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-semibold text-[var(--app-text-85)]">{item}</div>
                        <div className="mt-0.5 text-xs text-[var(--app-text-55)]">Etapa sincronizada com o painel</div>
                      </div>
                      <Check className="h-4 w-4 text-[#16a34a]" />
                    </motion.div>
                  ))}
                </div>
              </Card>
            </div>
          </Container>
        </section>

        <section id="planos" className="pt-20 sm:pt-28">
          <Container>
            <SectionHeader
              eyebrow="Planos"
              title="Escolha o ritmo da sua operação."
              description="Comece simples, evolua conforme a sua necessidade e mantenha a mesma experiência em cada fase."
            />
            <div className="mt-10 grid gap-4 lg:grid-cols-3">
              {plans.map((plan) => (
                <Card key={plan.name} className={`flex h-full flex-col p-6 ${plan.featured ? "border-[#ea580c]/35 bg-[rgba(234,88,12,0.06)]" : ""}`}>
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h3 className="text-lg font-semibold text-[var(--app-text-85)]">{plan.name}</h3>
                      <div className="mt-2 text-3xl font-semibold tracking-tight text-[var(--app-text-85)]">{plan.price}</div>
                    </div>
                    {plan.featured ? (
                      <span className="rounded-full bg-[#ea580c] px-3 py-1 text-[10px] font-bold uppercase tracking-[0.08em] !text-white">
                        popular
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-3 text-sm leading-6 text-[var(--app-text-60)]">{plan.description}</p>
                  <div className="mt-5 flex-1 space-y-3">
                    {plan.items.map((item) => (
                      <div key={item} className="flex items-center gap-2 text-sm font-medium text-[var(--app-text-70)]">
                        <Check className="h-4 w-4 text-[#16a34a]" />
                        {item}
                      </div>
                    ))}
                  </div>
                  <Link href="/signup" className={`mt-7 inline-flex min-h-[44px] items-center justify-center rounded-2xl text-sm font-bold ${plan.featured ? "bg-[#ea580c] !text-white hover:bg-[#c2410c]" : "border border-[var(--app-border)] bg-[var(--app-solid-surface)] text-[var(--app-text-70)] hover:bg-[var(--app-hover)]"}`}>
                    Começar agora
                  </Link>
                </Card>
              ))}
            </div>
          </Container>
        </section>

        <section className="pt-20 sm:pt-28">
          <Container>
            <Card className="relative overflow-hidden p-7 sm:p-10">
              <div className="absolute -right-24 -top-24 h-64 w-64 rounded-full bg-[rgba(234,88,12,0.14)] blur-3xl" />
              <div className="relative grid items-center gap-6 lg:grid-cols-[1fr_auto]">
                <div>
                  <Badge>Pronto para operar melhor</Badge>
                  <h2 className="mt-4 max-w-2xl text-3xl font-semibold tracking-tight text-[var(--app-text-85)] sm:text-4xl">
                    Dê para sua equipe uma rotina mais clara, bonita e automática.
                  </h2>
                </div>
                <Link href="/signup" className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-2xl bg-[#ea580c] px-5 text-sm font-bold !text-white hover:bg-[#c2410c]">
                  Criar conta <ArrowRight className="h-4 w-4" />
                </Link>
              </div>
            </Card>
          </Container>
        </section>
      </main>

      <footer className="mt-20 border-t border-[var(--app-border)]">
        <Container>
          <div className="grid gap-8 py-10 md:grid-cols-[1fr_auto]">
            <div>
              <div className="inline-flex items-center gap-2 text-sm font-semibold text-[var(--app-text-85)]">
                <Logo />
                AutoBot
              </div>
              <p className="mt-3 max-w-md text-sm leading-6 text-[var(--app-text-55)]">
                Plataforma para centralizar atendimento, agenda, mensagens e automações operacionais.
              </p>
              <p className="mt-4 text-xs text-[var(--app-text-35)]">
                © {new Date().getFullYear()} AutoBot. Todos os direitos reservados.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-8 text-sm text-[var(--app-text-60)] sm:grid-cols-3">
              <div className="space-y-2">
                <div className="text-[11px] font-bold uppercase tracking-[0.16em] text-[var(--app-text-45)]">Produto</div>
                <a href="#funcionalidades" className="block hover:text-[var(--app-text-85)]">Funcionalidades</a>
                <a href="#planos" className="block hover:text-[var(--app-text-85)]">Planos</a>
              </div>
              <div className="space-y-2">
                <div className="text-[11px] font-bold uppercase tracking-[0.16em] text-[var(--app-text-45)]">Empresa</div>
                <Link href="/termos" className="block hover:text-[var(--app-text-85)]">Termos</Link>
                <Link href="/privacidade" className="block hover:text-[var(--app-text-85)]">Privacidade</Link>
              </div>
              <div className="space-y-2">
                <div className="text-[11px] font-bold uppercase tracking-[0.16em] text-[var(--app-text-45)]">Créditos</div>
                <a href="https://heybrothers.vercel.app/" target="_blank" rel="noreferrer" className="block hover:text-[var(--app-text-85)]">
                  HEYBROTHERS
                </a>
              </div>
            </div>
          </div>
        </Container>
      </footer>
    </div>
  );
}
