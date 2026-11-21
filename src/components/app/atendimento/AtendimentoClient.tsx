"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { AlertCircle, AlertTriangle, BarChart3, Bot, Calendar as CalendarIcon, Check, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Copy, Eraser, ExternalLink, FileText, Info, Loader2, MapPin, Palette, Pencil, Plus, RefreshCw, Save, Search, Sparkles, Trash2, UserRound, Users, X, Zap } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { ATENDIMENTO_PROFESSOR_TIME_ZONE, STAGE_LABELS, STATUS_LABELS } from "@/lib/atendimento/constants";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import {
  inferTimeZoneFromPhoneCountryCode,
  resolveStudentTimezone,
  resolveTimeZoneFromCityInput,
  zonedDateTimeToUtcIso,
} from "@/lib/timezone";
import type { AtendimentoLeadListItem, AtendimentoSummary } from "@/lib/atendimento/types";
import { modalToast } from "@/lib/modalToast";
import { formatPhoneNumber } from "@/lib/phone";
import { formatAtendimentoDate, formatAtendimentoDateTime, leadMatchesSearchQuery } from "@/lib/atendimento/utils";
import {
  buildExperimentalClassPostAttendanceWhatsAppMessages,
  calculateDisplayRecurringOccurrence,
  EXPERIMENTAL_CLASS_DEFAULT_STUDENT_DASHBOARD_LINK,
  EXPERIMENTAL_CLASS_SLOT_TIMES,
  resolveRecurringOccurrenceSearchFromDate,
} from "@/lib/atendimento/experimentalClass";
import { AppModal } from "@/components/app/AppModal";
import { AppDateRangePicker, type AppDateRange } from "@/components/app/AppDateRangePicker";

const EMPTY_SUMMARY: AtendimentoSummary = {
  totalLeads: 0,
  novosLeads: 0,
  emAtendimento: 0,
  aulasExperimentaisAgendadas: 0,
  matriculasPendentes: 0,
  matriculados: 0,
  conversasNaoLidas: 0,
};

type ExperimentalGroupSettingsPayload = {
  enabled: boolean;
  professor_timezone?: string | null;
  capacity?: number;
  slots: Array<{
    enabled?: boolean;
    weekday?: string | null;
    professor_date?: string | null;
    professor_time?: string | null;
    professor_name?: string | null;
    professor_phone?: string | null;
    pair_name?: string | null;
    pair_category?: "experimental" | "recorrente";
    slot_type?: "experimental" | "recorrente";
    pair_id?: string | null;
  }>;
};

type ExperimentalGroupSlotType = "experimental" | "recorrente";
type ExperimentalGroupPairCategory = "experimental" | "recorrente";

type ExperimentalGroupPairUsagePayload = Record<
  string,
  {
    assigned_count?: number;
    has_assigned_members?: boolean;
    has_experimental_members?: boolean;
    members?: Array<{
      id: string;
      lead_id: string;
      full_name: string | null;
      phone: string | null;
    }>;
  }
>;

type ExperimentalGroupPairActivityPayload = Record<
  string,
  {
    latest_experimental_class?: {
      group_class_id: string;
      status?: string | null;
      professor_date?: string | null;
      professor_time?: string | null;
      professor_start_at: string;
      confirmed_at?: string | null;
      attendance_status?: string | null;
      attendance_checked_at?: string | null;
      lesson_link?: string | null;
      student_notification_sent_at?: string | null;
    } | null;
  }
>;

type ExperimentalGroupFormSlot = {
  enabled: boolean;
  weekday: string;
  professorDate: string;
  professor_time: string;
  professorName: string;
  professorPhone: string;
  pairName: string;
  pairCategory: ExperimentalGroupPairCategory;
  slotType: ExperimentalGroupSlotType;
  pairId: string;
};

type ExperimentalAvailabilityDateOption = {
  id: string;
  professorDate: string;
  leadDate: string;
  dayLabel: string;
  displayLabel: string;
  slotCount: number;
};

type ExperimentalAvailabilityTimeOption = {
  id: string;
  professorDate: string;
  professorTime: string;
  professorStartAt: string;
  leadDate: string;
  leadTime: string;
  displayLabel: string;
};

type ExperimentalAvailabilityPayload = {
  dates: ExperimentalAvailabilityDateOption[];
  slotsByDate: Record<string, ExperimentalAvailabilityTimeOption[]>;
  professor_timezone: string;
};

type ExperimentalAvailabilityByProfessorPayload = Record<string, ExperimentalAvailabilityPayload>;

type ExperimentalGroupSlotPayload = {
  id: string;
  group_class_id: string | null;
  pair_id: string | null;
  pair_name?: string | null;
  pair_category?: "experimental" | "recorrente" | null;
  slot_type: "experimental" | "recorrente";
  professor_name: string | null;
  professor_phone: string | null;
  professor_timezone: string;
  professor_weekday: string;
  professor_weekday_label: string;
  professor_date: string;
  professor_time: string;
  professor_start_at: string;
  lead_timezone: string;
  lead_date: string;
  lead_time: string;
  capacity: number;
  occupied_seats: number;
  available_seats: number;
  status: string;
  lesson_link: string | null;
  confirmed_at: string | null;
  members: Array<{
    id: string;
    lead_id: string;
    full_name: string | null;
    phone: string | null;
    status: string | null;
    student_notification_sent_at: string | null;
  }>;
  is_full: boolean;
  is_current_lead_assigned: boolean;
};

const EXPERIMENTAL_PROFESSOR_OPTIONS_CLIENT: Array<{ name: string; phone: string; short: string }> = [
  { name: "Lucas Brum", phone: "+55 65 9807-9407", short: "9807-9407" },
  { name: "Nathan Camargo", phone: "+55 65 9952-0166", short: "9952-0166" },
];

const EXPERIMENTAL_GROUP_WEEKDAY_SHORT_LABELS: Record<string, string> = {
  mon: "Seg",
  tue: "Ter",
  wed: "Qua",
  thu: "Qui",
  fri: "Sex",
  sat: "Sáb",
  sun: "Dom",
};

function buildExperimentalGroupFormPair(
  pairNumber: number,
  pairCategory: ExperimentalGroupPairCategory = "experimental",
): ExperimentalGroupFormSlot[] {
  const pairId = `pair-${pairNumber}`;
  return [
    {
      enabled: false,
      weekday: "",
      professorDate: "",
      professor_time: "",
      professorName: "",
      professorPhone: "",
      pairName: "",
      pairCategory,
      slotType: "experimental",
      pairId,
    },
    {
      enabled: false,
      weekday: "",
      professorDate: "",
      professor_time: "",
      professorName: "",
      professorPhone: "",
      pairName: "",
      pairCategory,
      slotType: "recorrente",
      pairId,
    },
  ];
}

function createDefaultExperimentalGroupFormSlots() {
  return [...buildExperimentalGroupFormPair(1), ...buildExperimentalGroupFormPair(2)];
}

function weekdayKeyFromDateInTimeZone(date: Date, timeZone: string): string {
  const raw = new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    timeZone,
  })
    .format(date)
    .toLowerCase()
    .slice(0, 3);

  switch (raw) {
    case "mon":
      return "mon";
    case "tue":
      return "tue";
    case "wed":
      return "wed";
    case "thu":
      return "thu";
    case "fri":
      return "fri";
    case "sat":
      return "sat";
    case "sun":
      return "sun";
    default:
      return raw;
  }
}

function nextWeekdayDayLabelInTimeZone(
  weekday: string,
  timeZone: string,
  fromDate: Date = new Date(),
): string {
  for (let offset = 0; offset < 14; offset += 1) {
    const candidate = new Date(fromDate.getTime() + offset * 24 * 60 * 60 * 1000);
    if (weekdayKeyFromDateInTimeZone(candidate, timeZone) !== weekday) continue;
    return new Intl.DateTimeFormat("pt-BR", {
      day: "numeric",
      timeZone,
    }).format(candidate);
  }
  return "—";
}

function normalizeExperimentalAvailabilityPayload(value: any): ExperimentalAvailabilityPayload | null {
  if (!value || !Array.isArray(value.dates)) return null;
  const dates: ExperimentalAvailabilityDateOption[] = value.dates.map((item: any) => ({
    id: String(item?.id ?? "").trim(),
    professorDate: String(item?.professorDate ?? "").trim(),
    leadDate: String(item?.leadDate ?? "").trim(),
    dayLabel: String(item?.dayLabel ?? "").trim(),
    displayLabel: String(item?.displayLabel ?? "").trim(),
    slotCount: Math.max(0, Number(item?.slotCount ?? 0)),
  }));
  const rawSlotsByDate =
    value?.slotsByDate && typeof value.slotsByDate === "object" ? (value.slotsByDate as Record<string, any[]>) : {};
  const slotsByDate: Record<string, ExperimentalAvailabilityTimeOption[]> = {};
  for (const key of Object.keys(rawSlotsByDate)) {
    const rawSlots = Array.isArray(rawSlotsByDate[key]) ? rawSlotsByDate[key] : [];
    slotsByDate[String(key)] = rawSlots.map((slot: any) => ({
      id: String(slot?.id ?? "").trim(),
      professorDate: String(slot?.professorDate ?? "").trim(),
      professorTime: String(slot?.professorTime ?? "").trim(),
      professorStartAt: String(slot?.professorStartAt ?? "").trim(),
      leadDate: String(slot?.leadDate ?? "").trim(),
      leadTime: String(slot?.leadTime ?? "").trim(),
      displayLabel: String(slot?.displayLabel ?? "").trim(),
    }));
  }
  return {
    dates: dates.filter((item) => item.id),
    slotsByDate,
    professor_timezone:
      String(value?.professor_timezone ?? "").trim() || ATENDIMENTO_PROFESSOR_TIME_ZONE,
  };
}

function normalizeExperimentalAvailabilityByProfessorPayload(
  value: unknown,
): ExperimentalAvailabilityByProfessorPayload {
  if (!value || typeof value !== "object") return {};
  const result: ExperimentalAvailabilityByProfessorPayload = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    const normalized = normalizeExperimentalAvailabilityPayload(entry);
    if (normalized) result[String(key)] = normalized;
  }
  return result;
}

function getExperimentalAvailabilitySlotsForDate(
  availability: ExperimentalAvailabilityPayload | null | undefined,
  dateId: string | null | undefined,
): ExperimentalAvailabilityTimeOption[] {
  const key = String(dateId ?? "").trim();
  if (!key) return [];
  return Array.isArray(availability?.slotsByDate?.[key]) ? availability!.slotsByDate[key] : [];
}

function getExperimentalAvailabilityWeekdayForDate(
  availability: ExperimentalAvailabilityPayload | null | undefined,
  dateId: string | null | undefined,
): string {
  const firstSlot = getExperimentalAvailabilitySlotsForDate(availability, dateId)[0];
  if (!firstSlot?.professorStartAt) return "";
  return weekdayKeyFromDateInTimeZone(
    new Date(firstSlot.professorStartAt),
    String(availability?.professor_timezone ?? "").trim() || ATENDIMENTO_PROFESSOR_TIME_ZONE,
  );
}

function resolveExperimentalAvailabilityDateIdByProfessorDate(
  availability: ExperimentalAvailabilityPayload | null | undefined,
  professorDate: string | null | undefined,
): string {
  const normalizedProfessorDate = String(professorDate ?? "").trim().slice(0, 10);
  if (!normalizedProfessorDate) return "";
  const dates = Array.isArray(availability?.dates) ? availability!.dates : [];
  const matchedDate = dates.find(
    (dateOption) => String(dateOption?.professorDate ?? "").trim().slice(0, 10) === normalizedProfessorDate,
  );
  return String(matchedDate?.id ?? "").trim();
}

function resolveExperimentalAvailabilityDateIdForGroupSlot(
  availability: ExperimentalAvailabilityPayload | null | undefined,
  slot: ExperimentalGroupFormSlot,
): string {
  const weekday = String(slot.weekday ?? "").trim();
  if (!weekday) return "";
  const dates = Array.isArray(availability?.dates) ? availability!.dates : [];
  const preferred = dates.find((dateOption) => {
    if (getExperimentalAvailabilityWeekdayForDate(availability, dateOption.id) !== weekday) return false;
    if (!slot.professor_time) return true;
    return getExperimentalAvailabilitySlotsForDate(availability, dateOption.id).some(
      (timeOption) => timeOption.professorTime === slot.professor_time,
    );
  });
  if (preferred?.id) return preferred.id;
  const fallback = dates.find(
    (dateOption) => getExperimentalAvailabilityWeekdayForDate(availability, dateOption.id) === weekday,
  );
  return String(fallback?.id ?? "").trim();
}

function resolveExperimentalGroupSelectedDateIdForPair(params: {
  pairId: string;
  storedDateIdsByPairId: Record<string, string>;
  availability: ExperimentalAvailabilityPayload | null | undefined;
  slot: ExperimentalGroupFormSlot;
  hasExperimentalMembers: boolean;
  assignedProfessorDate: string | null | undefined;
  preferAssignedProfessorDate?: boolean;
}): string {
  const availabilityDates = Array.isArray(params.availability?.dates) ? params.availability!.dates : [];
  const availableDateIds = new Set(
    availabilityDates.map((dateOption) => String(dateOption?.id ?? "").trim()).filter(Boolean),
  );
  const assignedProfessorDateId = resolveExperimentalAvailabilityDateIdByProfessorDate(
    params.availability,
    params.assignedProfessorDate,
  );
  if (
    params.preferAssignedProfessorDate !== false &&
    params.hasExperimentalMembers &&
    assignedProfessorDateId &&
    availableDateIds.has(assignedProfessorDateId)
  ) {
    return assignedProfessorDateId;
  }
  const savedProfessorDateId = resolveExperimentalAvailabilityDateIdByProfessorDate(
    params.availability,
    params.slot.professorDate,
  );
  if (savedProfessorDateId && availableDateIds.has(savedProfessorDateId)) {
    return savedProfessorDateId;
  }
  const storedDateId = String(params.storedDateIdsByPairId[params.pairId] ?? "").trim();
  if (storedDateId && availableDateIds.has(storedDateId)) return storedDateId;
  const assignedProfessorDate = String(params.assignedProfessorDate ?? "").trim();
  if (params.preferAssignedProfessorDate !== false && params.hasExperimentalMembers && assignedProfessorDate) {
    return assignedProfessorDate;
  }
  return resolveExperimentalAvailabilityDateIdForGroupSlot(params.availability, params.slot);
}

function experimentalAssignedProfessorForLead(lead: AtendimentoLeadListItem | null | undefined): { name: string; phone: string; short: string } | null {
  if (!lead) return null;
  const flatName = String((lead as any)?.experimental_class_professor_name ?? "").trim();
  const flatPhone = String((lead as any)?.experimental_class_professor_phone ?? "").trim();
  if (flatName && flatPhone) {
    const m = EXPERIMENTAL_PROFESSOR_OPTIONS_CLIENT.find((p) => p.phone === flatPhone && p.name === flatName);
    if (m) return m;
  }
  if (flatPhone) {
    const m = EXPERIMENTAL_PROFESSOR_OPTIONS_CLIENT.find((p) => p.phone === flatPhone);
    if (m) return m;
  }
  const bk = lead.experimental_class_booking as any;
  const bkName = String(bk?.assigned_professor_name ?? "").trim();
  const bkPhone = String(bk?.assigned_professor_phone ?? "").trim();
  if (bkName && bkPhone) {
    const m = EXPERIMENTAL_PROFESSOR_OPTIONS_CLIENT.find((p) => p.phone === bkPhone && p.name === bkName);
    if (m) return m;
  }
  if (bkPhone) {
    const m = EXPERIMENTAL_PROFESSOR_OPTIONS_CLIENT.find((p) => p.phone === bkPhone);
    if (m) return m;
  }
  return null;
}

function experimentalLessonLinkForLead(lead: AtendimentoLeadListItem | null | undefined): string {
  if (!lead) return "";
  const bk = lead.experimental_class_booking as any;
  const fromBk = String(bk?.lesson_link ?? "").trim();
  if (fromBk) return fromBk;
  return String((lead as any)?.experimental_class_link ?? "").trim();
}

function experimentalGroupScheduleReadyForLead(
  lead: AtendimentoLeadListItem | null | undefined,
): boolean {
  if (!lead || !isLeadAssignedToExperimentalGroup(lead)) return false;
  const professorDate = String((lead as any)?.experimental_class_professor_date ?? "").slice(0, 10).trim();
  const professorTime = String((lead as any)?.experimental_class_professor_time ?? "").trim();
  const leadDate = String((lead as any)?.experimental_class_lead_date ?? "").trim();
  const leadTime = String((lead as any)?.experimental_class_lead_time ?? "").trim();
  return Boolean((professorDate && professorTime) || (leadDate && leadTime));
}

function experimentalBookingIdForLead(lead: AtendimentoLeadListItem | null | undefined): string {
  if (!lead) return "";
  const idFromLead = String((lead as any)?.experimental_class_booking_id ?? "").trim();
  if (idFromLead) return idFromLead;
  const bk = lead.experimental_class_booking as any;
  const fromBk = String(bk?.id ?? "").trim();
  if (fromBk) return fromBk;
  return "";
}

function experimentalHasAnyDisparoConcluido(lead: AtendimentoLeadListItem | null | undefined): boolean {
  if (!lead) return false;
  const bk = lead.experimental_class_booking as any;
  const sStu = String(bk?.student_start_notification_sent_at ?? "").trim();
  const sAtt = String(bk?.attendant_start_notification_sent_at ?? "").trim();
  const att = String(bk?.attendance_status ?? "").trim();
  const st = String(bk?.status ?? "").trim().toLowerCase();
  const flatStu = String((lead as any)?.experimental_class_student_notification_sent_at ?? "").trim();
  const flatAtt = String((lead as any)?.experimental_class_attendant_notification_sent_at ?? "").trim();
  return Boolean(sStu || sAtt || flatStu || flatAtt || att === "attended" || att === "no_show" || st === "cancelled");
}

type LeadDetailsTab = "visao_geral" | "agendamentos" | "historico" | "observacoes";
const LEAD_DETAILS_TABS: ReadonlyArray<{ id: LeadDetailsTab; label: string; icon: JSX.Element }> = [
  { id: "visao_geral", label: "Visão geral", icon: <UserRound className="h-4 w-4" /> },
  { id: "agendamentos", label: "Agendamentos", icon: <CalendarIcon className="h-4 w-4" /> },
  { id: "historico", label: "Contrato", icon: <FileText className="h-4 w-4" /> },
  { id: "observacoes", label: "Observações", icon: <Pencil className="h-4 w-4" /> },
];

function buildInitials(name: string | null | undefined): string {
  const clean = String(name ?? "").trim();
  if (!clean) return "??";
  const parts = clean.split(/\s+/).filter(Boolean);
  if (!parts.length) return "??";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/**
 * Helper ÚNICA para definir classes dos AVATARES de acordo com as
 * 4 regras de cor do modal "Legenda das Cores" (Palette 🎨).
 *
 * APLICA-SE IDENTICAMENTE em:
 *   · Avatar LISTA LATERAL  (sidebar: size = "small" (h-11 w-11), includeRings varia por isSelected)
 *   · Avatar GRANDE topo detalhe EXPERIMENTAL (size = "big" (h-16 w-16), includeRings = true)
 *   · Avatar GRANDE topo detalhe MATRÍCULA   (size = "big" (h-16 w-16), includeRings = true)
 *
 * Regras — precedência de cima para baixo (a primeira que bater ganha):
 *   1) AZUL   #2563eb  = MATRÍCULA EM PROCESSO: tem recurring_registration_step > 0
 *                        E NÃO está com matrícula concluída/aluno efetivo.
 *   2) VERDE  #16a34a  = professor atribuído + link da aula definido
 *                        OU turma experimental já atribuída com dia/horário herdados
 *                        + NÃO matriculado (SÓ vence se a matrícula NÃO estiver em processo).
 *   3) AMARELO #eab308 = Card Status "Dados básicos coletados / Nenhum passo pendente
 *                        nessa etapa" (step null e NÃO matriculado).
 *   4) LARANJA #ea580c = padrão (fallback; qualquer outro cenário).
 */
type AvatarSize = "small" | "big";
function getAvatarColorClassesForLead(
  lead: AtendimentoLeadListItem | null | undefined,
  opts?: {
    size?: AvatarSize;
    isSelected?: boolean;
  }
): string {
  const size = opts?.size ?? "small";
  const isSelected = Boolean(opts?.isSelected);

  const bigSizeBase =
    size === "big"
      ? "flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl sm:h-16 sm:w-16 sm:rounded-full text-[22px] font-semibold"
      : "";
  const smallSizeBase =
    size === "small"
      ? "flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[14px] font-semibold"
      : "";
  const sizeBase = bigSizeBase || smallSizeBase;

  if (!lead) {
    if (isSelected) {
      return `${sizeBase} !bg-[#ea580c] !text-white ring-[3px] ring-[#c2410c] shadow-[0_2px_6px_rgba(234,88,12,0.42)] transition-none hover:!bg-[#ea580c] hover:!ring-[#c2410c]`;
    }
    return `${sizeBase} !bg-[#ea580c] !text-white transition-none hover:!bg-[#ea580c]`;
  }

  const step = buildRecurringMetaForVisaoGeral(lead);
  const matriculaConcluida = isLeadMatriculaConcluida(lead);

  const recurringRegistrationStep = (lead as any)?.recurring_registration_step;
  const hasStep = typeof recurringRegistrationStep === "number" && recurringRegistrationStep > 0;
  const hasRecurringPass =
    typeof (lead as any)?.recurring_registration_password === "string" &&
    String((lead as any).recurring_registration_password).trim().length >= 4;
  const hasLegacyTempPass =
    typeof (lead as any)?.signup_password_raw_temp === "string" &&
    String((lead as any).signup_password_raw_temp).trim().length >= 4;
  const recurringTrulyStarted =
    hasStep || hasRecurringPass || hasLegacyTempPass || matriculaConcluida;

  const azulPorCadastroIniciadoOuConcluido = recurringTrulyStarted;
  const matriculaEmProcesso = !matriculaConcluida && hasStep;

  const dadosBasicosOkNadaPendente =
    (step === null || step === undefined) && !matriculaConcluida && !recurringTrulyStarted;

  const prof = experimentalAssignedProfessorForLead(lead);
  const link = experimentalLessonLinkForLead(lead);
  const temProfessor = prof !== null && prof !== undefined;
  const temLink = Boolean(link);
  const professorELinkOk =
    temProfessor && temLink && !matriculaConcluida && !recurringTrulyStarted;
  const turmaExperimentalAgendadaOk =
    experimentalGroupScheduleReadyForLead(lead) && !matriculaConcluida && !recurringTrulyStarted;

  // REGRA 1: AZUL (MATRÍCULA EM PROCESSO OU JÁ CONCLUÍDA / ALUNO RECORRENTE).
  // VENCE DE TODAS as outras cores. Se passou pelo cadastro inicial OU já está
  // matriculado, AVATAR SEMPRE É AZUL (nunca vira verde/amarelo/laranja de
  // volta, mesmo que a aula experimental tivesse sido concluída antes).
  if (azulPorCadastroIniciadoOuConcluido) {
    if (isSelected || size === "big") {
      return `${sizeBase} !bg-[#2563eb] !text-white ring-[3px] ring-[#1d4ed8] shadow-[0_2px_6px_rgba(37,99,235,0.42)] transition-none hover:!bg-[#2563eb] hover:!ring-[#1d4ed8]`;
    }
    return `${sizeBase} !bg-[#2563eb] !text-white transition-none hover:!bg-[#2563eb]`;
  }

  // REGRA 2: VERDE (prof + link OU turma experimental já atribuída com horário herdado)
  if (professorELinkOk || turmaExperimentalAgendadaOk) {
    if (isSelected || size === "big") {
      return `${sizeBase} !bg-[#16a34a] !text-white ring-[3px] ring-[#15803d] shadow-[0_2px_6px_rgba(22,163,74,0.42)] transition-none hover:!bg-[#16a34a] hover:!ring-[#15803d]`;
    }
    return `${sizeBase} !bg-[#16a34a] !text-white transition-none hover:!bg-[#16a34a]`;
  }

  if (dadosBasicosOkNadaPendente) {
    if (isSelected || size === "big") {
      return `${sizeBase} !bg-[#eab308] !text-white ring-[3px] ring-[#ca8a04] shadow-[0_2px_6px_rgba(202,138,4,0.5)] transition-none hover:!bg-[#eab308] hover:!ring-[#ca8a04]`;
    }
    return `${sizeBase} !bg-[#eab308] !text-white transition-none hover:!bg-[#eab308]`;
  }

  // --- REGRA 4: LARANJA padrão ---
  if (isSelected || size === "big") {
    return `${sizeBase} !bg-[#ea580c] !text-white ring-[3px] ring-[#c2410c] shadow-[0_2px_6px_rgba(234,88,12,0.42)] transition-none hover:!bg-[#ea580c] hover:!ring-[#c2410c]`;
  }
  return `${sizeBase} !bg-[#ea580c] !text-white transition-none hover:!bg-[#ea580c]`;
}

function deriveLeadEffectiveTimeZone(lead: AtendimentoLeadListItem | null | undefined): string {
  if (!lead) return ATENDIMENTO_PROFESSOR_TIME_ZONE;
  const cityRaw = String((lead as any).city ?? "").trim();
  const stateRaw = String((lead as any).state ?? "").trim();
  const phoneRaw = String(lead.phone ?? "").trim();
  if (cityRaw) {
    const r = resolveTimeZoneFromCityInput({
      city: cityRaw,
      state: stateRaw || null,
      phone: phoneRaw || null,
      allowPhoneCountryFallback: true,
    });
    if (r?.timeZone) return r.timeZone;
  }
  const savedTz = String((lead as any).timezone ?? "").trim();
  return savedTz || ATENDIMENTO_PROFESSOR_TIME_ZONE;
}

function leadHasStateAndCityForExperimentalGroup(
  lead: AtendimentoLeadListItem | null | undefined,
): boolean {
  if (!lead) return false;
  const stateRaw = String((lead as any)?.state ?? "").trim();
  const cityRaw = String((lead as any)?.city ?? "").trim();
  return Boolean(stateRaw && cityRaw);
}

function leadHasNameForExperimentalGroup(
  lead: AtendimentoLeadListItem | null | undefined,
): boolean {
  if (!lead) return false;
  const nameRaw = String((lead as any)?.full_name ?? "").trim();
  return Boolean(nameRaw);
}

function normalizeExperimentalGroupErrorMessage(value: unknown, fallback: string): string {
  const message = String(value ?? "").trim();
  if (
    /(atendimento_experimental_group_classes|atendimento_experimental_group_class_members|attendance_(status|checked_at)|recurring_class_(group_pair_id|group_status|weekday|weekday_label|professor_name|professor_phone|professor_time|lead_time|professor_timezone|lead_timezone|first_class_at|student_start_notification_sent_at|attendant_start_notification_sent_at))/i.test(
      message,
    ) &&
    /(schema cache|could not find the table|could not find the '.*' column|relation .* does not exist|column .* does not exist|PGRST205|42P01|PGRST204|42703)/i.test(
      message,
    )
  ) {
    return "As turmas em grupo ainda não estão disponíveis neste ambiente. Atualize a estrutura do banco e recarregue a página.";
  }
  return message || fallback;
}

function recurringAssignedProfessorForGroupLead(
  lead: AtendimentoLeadListItem | null | undefined,
): { name: string; phone: string } | null {
  if (!lead) return null;
  const nm = String((lead as any)?.recurring_class_professor_name ?? "").trim();
  const ph = String((lead as any)?.recurring_class_professor_phone ?? "").trim();
  if (!nm && !ph) return null;
  return { name: nm || "Professor(a)", phone: ph };
}

function isLeadAssignedToRecurringGroup(lead: AtendimentoLeadListItem | null | undefined): boolean {
  if (!lead) return false;
  const assignedPairId = String((lead as any)?.recurring_class_group_pair_id ?? "").trim();
  const assignedStatus = String((lead as any)?.recurring_class_group_status ?? "").trim().toLowerCase();
  return Boolean(assignedPairId && assignedStatus !== "removed");
}

function hasLeadRecurringManualConfigSignal(lead: AtendimentoLeadListItem | null | undefined): boolean {
  if (!lead) return false;
  const weekdayRaw = String((lead as any)?.recurring_class_weekday ?? "").trim();
  const weekdayLabelRaw = String((lead as any)?.recurring_class_weekday_label ?? "").trim();
  const professorTimeRaw = String((lead as any)?.recurring_class_professor_time ?? "").trim();
  const leadTimeRaw = String((lead as any)?.recurring_class_lead_time ?? "").trim();
  const professorNameRaw = String((lead as any)?.recurring_class_professor_name ?? "").trim();
  const professorPhoneRaw = String((lead as any)?.recurring_class_professor_phone ?? "").trim();
  return Boolean(
    weekdayRaw ||
      weekdayLabelRaw ||
      professorTimeRaw ||
      leadTimeRaw ||
      professorNameRaw ||
      professorPhoneRaw,
  );
}

function hasLeadRecurringFlowActive(lead: AtendimentoLeadListItem | null | undefined): boolean {
  if (!lead) return false;
  if (isLeadAssignedToRecurringGroup(lead)) return true;
  const recurringRegistrationStep = Number((lead as any)?.recurring_registration_step ?? NaN);
  const hasStep = Number.isFinite(recurringRegistrationStep) && recurringRegistrationStep > 0;
  const hasRecurringPass =
    typeof (lead as any)?.recurring_registration_password === "string" &&
    String((lead as any)?.recurring_registration_password ?? "").trim().length >= 4;
  const hasLegacyTempPass =
    typeof (lead as any)?.signup_password_raw_temp === "string" &&
    String((lead as any)?.signup_password_raw_temp ?? "").trim().length >= 4;
  return (
    hasStep ||
    hasRecurringPass ||
    hasLegacyTempPass ||
    hasLeadRecurringManualConfigSignal(lead) ||
    isLeadMatriculaConcluida(lead)
  );
}

function isLeadAssignedToAnyGroup(lead: AtendimentoLeadListItem | null | undefined): boolean {
  return isLeadAssignedToExperimentalGroup(lead) || isLeadAssignedToRecurringGroup(lead);
}

function deriveExperimentalGroupCardState(params: {
  lead: AtendimentoLeadListItem | null | undefined;
  settingsEnabled: boolean;
}) {
  const lead = params.lead;
  const isStudentLead = isLeadMatriculaConcluida(lead as AtendimentoLeadListItem);
  const reasons: string[] = [];
  const hardReasons: string[] = [];
  const phoneRaw = String(lead?.phone ?? "").trim();
  const phoneDigits = phoneRaw.replace(/\D/g, "");
  const hasValidPhone =
    /^55\d{10,11}$/.test(phoneDigits) ||
    /^1\d{10}$/.test(phoneDigits) ||
    /^351\d{9}$/.test(phoneDigits) ||
    phoneDigits.length >= 10;
  const hasAssignedProfessor = isStudentLead
    ? Boolean(recurringAssignedProfessorForGroupLead(lead))
    : Boolean(experimentalAssignedProfessorForLead(lead));
  const assignedGroupId = String((lead as any)?.experimental_class_group_class_id ?? "").trim();
  const assignedStatus = String((lead as any)?.experimental_class_group_status ?? "").trim().toLowerCase();
  const alreadyAssignedToGroup = Boolean(
    assignedGroupId && assignedStatus && assignedStatus !== "removed",
  );
  const alreadyAssignedToRecurringGroup = isLeadAssignedToRecurringGroup(lead);

  if (!params.settingsEnabled) reasons.push("Ative a funcionalidade e configure pelo menos uma turma com dia e horário.");
  if (!hasValidPhone) reasons.push("Esse registro precisa ter um telefone válido para entrar em uma turma.");
  if (!leadHasNameForExperimentalGroup(lead)) {
    reasons.push("Para atribuir uma turma a este registro, informe primeiro o nome.");
  }
  if (!leadHasStateAndCityForExperimentalGroup(lead)) {
    reasons.push("Para atribuir uma turma a este registro, informe primeiro o estado e a cidade.");
  }
  if (!hasAssignedProfessor && !alreadyAssignedToGroup && !alreadyAssignedToRecurringGroup) {
    reasons.push(
      isStudentLead
        ? "Selecione primeiro o professor das aulas recorrentes."
        : "Selecione primeiro o professor deste registro.",
    );
  }
  return {
    disabled: hardReasons.length > 0 && !alreadyAssignedToGroup && !alreadyAssignedToRecurringGroup,
    reasons: [...hardReasons, ...reasons],
    alreadyAssignedToGroup: alreadyAssignedToGroup || alreadyAssignedToRecurringGroup,
    interestRegistered: Boolean((lead as any)?.experimental_class_group_interest),
  };
}

function isLeadAssignedToExperimentalGroup(lead: AtendimentoLeadListItem | null | undefined): boolean {
  if (!lead) return false;
  const assignedGroupId = String((lead as any)?.experimental_class_group_class_id ?? "").trim();
  const assignedStatus = String((lead as any)?.experimental_class_group_status ?? "").trim().toLowerCase();
  return Boolean(assignedGroupId && assignedStatus !== "removed");
}

function isLeadMarkedForExperimentalGroup(lead: AtendimentoLeadListItem | null | undefined): boolean {
  if (!lead) return false;
  return isLeadAssignedToAnyGroup(lead);
}

function resolveAssignedExperimentalGroupSlot(params: {
  slots: ExperimentalGroupSlotPayload[];
  lead: AtendimentoLeadListItem | null | undefined;
  leadSlotType: "experimental" | "recorrente" | null;
}): ExperimentalGroupSlotPayload | null {
  const lead = params.lead;
  const desiredSlotType = params.leadSlotType;
  const assignedSlots = params.slots.filter((slot) => slot.is_current_lead_assigned);
  if (!assignedSlots.length) return null;

  const assignedExperimentalGroupId = String(
    (lead as any)?.experimental_class_group_class_id ?? "",
  ).trim();
  const assignedProfessorStartAt = String(
    (lead as any)?.experimental_class_professor_start_at ?? "",
  ).trim();
  const assignedProfessorDate = String((lead as any)?.experimental_class_professor_date ?? "").trim();
  const assignedProfessorTime = String((lead as any)?.experimental_class_professor_time ?? "").trim();
  const assignedProfessorPhone = String((lead as any)?.experimental_class_professor_phone ?? "").trim();
  const matchedExperimentalSlot =
    assignedSlots.find(
      (slot) =>
        slot.slot_type === "experimental" &&
        ((assignedExperimentalGroupId &&
          String(slot.group_class_id ?? "").trim() === assignedExperimentalGroupId) ||
          (assignedProfessorStartAt &&
            String(slot.professor_start_at ?? "").trim() === assignedProfessorStartAt) ||
          ((assignedProfessorDate &&
            String(slot.professor_date ?? "").trim() === assignedProfessorDate &&
            assignedProfessorTime &&
            String(slot.professor_time ?? "").trim() === assignedProfessorTime &&
            (!assignedProfessorPhone ||
              String(slot.professor_phone ?? "").trim() === assignedProfessorPhone)))),
    ) ?? null;
  if (matchedExperimentalSlot) return matchedExperimentalSlot;

  const assignedRecurringPairId = String((lead as any)?.recurring_class_group_pair_id ?? "").trim();
  const matchedRecurringSlot =
    assignedSlots.find(
      (slot) =>
        slot.slot_type === "recorrente" &&
        (!assignedRecurringPairId || String(slot.pair_id ?? "").trim() === assignedRecurringPairId),
    ) ?? null;
  if (matchedRecurringSlot) return matchedRecurringSlot;

  if (desiredSlotType === "experimental") {
    return (
      assignedSlots.find((slot) => slot.slot_type === "experimental") ??
      null
    );
  }

  if (desiredSlotType === "recorrente") {
    return (
      assignedSlots.find((slot) => slot.slot_type === "recorrente") ??
      null
    );
  }

  return assignedSlots[0] ?? null;
}

function hasLeadConfirmedPaymentForRecurringNotificationsClient(
  lead: AtendimentoLeadListItem | null | undefined,
): boolean {
  if (!lead) return false;
  const recurringGroupPairId = String((lead as any)?.recurring_class_group_pair_id ?? "").trim();
  const recurringGroupStatus = String((lead as any)?.recurring_class_group_status ?? "")
    .trim()
    .toLowerCase();
  if (recurringGroupPairId && recurringGroupStatus !== "removed") {
    return true;
  }
  const payStatusRaw = String(
    (lead as any)?.recurring_payment_status ?? (lead as any)?.payment_status ?? "",
  ).trim().toLowerCase();
  const payConfirmedAtRaw = String(
    (lead as any)?.recurring_payment_confirmed_at ?? (lead as any)?.payment_confirmed_at ?? "",
  ).trim();
  return payStatusRaw === "confirmado" || Boolean(payConfirmedAtRaw && payConfirmedAtRaw !== "null");
}

function extractLocalDateFromUtcIso(iso: string, timeZone: string): string {
  try {
    const fmt = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    return fmt.format(new Date(iso));
  } catch {
    return "";
  }
}

function extractLocalTimeFromUtcIso(iso: string, timeZone: string): string {
  try {
    const fmt = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hour12: false,
      hour: "2-digit",
      minute: "2-digit",
    });
    const out = fmt.format(new Date(iso));
    return out.replace(/\s+/g, "");
  } catch {
    return "";
  }
}

function isExperimentalClassPast(lead: AtendimentoLeadListItem | null | undefined): boolean {
  if (!lead) return false;
  const l = lead as any;
  const nowMs = Date.now();
  const tryIso = (iso: unknown): number | null => {
    const s = String(iso ?? "").trim();
    if (!s) return null;
    const d = new Date(s).getTime();
    if (!Number.isFinite(d) || d <= 0) return null;
    return d;
  };
  const tryFromDateParts = (date: unknown, time: unknown, tz: unknown): number | null => {
    const d = String(date ?? "").trim();
    const t = String(time ?? "").trim();
    if (!d || !t) return null;
    try {
      const utcIso = zonedDateTimeToUtcIso({
        date: d,
        time: t,
        timeZone: String(tz ?? ATENDIMENTO_PROFESSOR_TIME_ZONE).trim() || ATENDIMENTO_PROFESSOR_TIME_ZONE,
      });
      const n = new Date(utcIso).getTime();
      if (!Number.isFinite(n) || n <= 0) return null;
      return n;
    } catch {
      return null;
    }
  };
  let bestMs: number | null = null;
  const profStartMs = tryIso(l.experimental_class_professor_start_at ?? l.professor_start_at);
  if (profStartMs) bestMs = bestMs == null ? profStartMs : Math.min(bestMs, profStartMs);
  const leadStartMs = tryIso(l.experimental_class_lead_start_at ?? l.lead_start_at);
  if (leadStartMs) bestMs = bestMs == null ? leadStartMs : Math.min(bestMs, leadStartMs);
  const bkProfStartMs = tryIso(l.experimental_class_booking?.professor_start_at ?? l.latest_experimental_class_booking?.professor_start_at ?? l.future_experimental_class_booking?.professor_start_at);
  if (bkProfStartMs) bestMs = bestMs == null ? bkProfStartMs : Math.min(bestMs, bkProfStartMs);
  const bkLeadStartMs = tryIso(l.experimental_class_booking?.lead_start_at ?? l.latest_experimental_class_booking?.lead_start_at ?? l.future_experimental_class_booking?.lead_start_at);
  if (bkLeadStartMs) bestMs = bestMs == null ? bkLeadStartMs : Math.min(bestMs, bkLeadStartMs);
  if (bestMs == null) {
    const profTz = String(l.experimental_class_booking?.professor_timezone ?? l.latest_experimental_class_booking?.professor_timezone ?? ATENDIMENTO_PROFESSOR_TIME_ZONE).trim() || ATENDIMENTO_PROFESSOR_TIME_ZONE;
    const flatProfMs = tryFromDateParts(l.experimental_class_professor_date, l.experimental_class_professor_time, profTz);
    if (flatProfMs) bestMs = bestMs == null ? flatProfMs : Math.min(bestMs, flatProfMs);
    const bkProfDate = String(l.experimental_class_booking?.professor_date ?? l.latest_experimental_class_booking?.professor_date ?? "").trim();
    const bkProfTime = String(l.experimental_class_booking?.professor_time ?? l.latest_experimental_class_booking?.professor_time ?? "").trim();
    const bkProfMs = tryFromDateParts(bkProfDate, bkProfTime, profTz);
    if (bkProfMs) bestMs = bestMs == null ? bkProfMs : Math.min(bestMs, bkProfMs);
  }
  if (bestMs == null) return false;
  return bestMs < nowMs;
}

function hasActiveExperimentalDisplaySignal(lead: AtendimentoLeadListItem | null | undefined): boolean {
  if (!lead) return false;

  const futureBooking = (lead as any)?.future_experimental_class_booking as any;
  if (futureBooking) {
    const status = String(futureBooking?.status ?? "").trim().toLowerCase();
    if (status !== "cancelled") return true;
  }

  const bestBooking =
    ((lead as any)?.latest_experimental_class_booking as any) ??
    ((lead as any)?.experimental_class_booking as any);
  if (bestBooking) {
    const status = String(bestBooking?.status ?? "").trim().toLowerCase();
    if (status && status !== "cancelled") return true;
    if (status === "cancelled") return false;
  }

  const flatStatus = String(
    (lead as any)?.experimental_class_booking_status ??
      (lead as any)?.experimental_class_status ??
      "",
  )
    .trim()
    .toLowerCase();
  const hasFlatExperimentalData = Boolean(
    String((lead as any)?.experimental_class_booking_id ?? "").trim() ||
      String((lead as any)?.experimental_class_lead_date ?? "").trim() ||
      String((lead as any)?.experimental_class_lead_time ?? "").trim() ||
      String((lead as any)?.experimental_class_professor_date ?? "").trim() ||
      String((lead as any)?.experimental_class_professor_time ?? "").trim() ||
      String((lead as any)?.experimental_class_lead_start_at ?? "").trim() ||
      String((lead as any)?.experimental_class_professor_start_at ?? "").trim(),
  );
  if (flatStatus === "cancelled") return false;
  if (hasFlatExperimentalData && flatStatus !== "cancelled") return true;

  const latestCancelled =
    Boolean(String((lead as any)?.latest_experimental_class_cancelled_at ?? "").trim()) ||
    String((lead as any)?.latest_experimental_class_event ?? "")
      .trim()
      .toLowerCase() === "experimental_class_cancelled";
  if (latestCancelled) return false;

  const stage = String(lead.funnel_stage ?? "").trim().toLowerCase();
  return [
    "aula_experimental_convidada",
    "pre_cadastro_concluido",
    "aula_experimental_agendada",
  ].includes(stage);
}

function applyPhoneMask(input: string): string {
  return formatPhoneNumber(input, { defaultCountry: "BR", includeCountryCode: true });
}

function applyPhoneInputMask(input: string): string {
  return formatPhoneNumber(input, { includeCountryCode: true });
}

function normalizeRecurringWeekdayToken(raw: unknown): string {
  const s = String(raw ?? "").trim().toLowerCase().slice(0, 3);
  if (!s) return "";
  if (["mon", "seg", "segunda"].some((x) => s.startsWith(x) || x.startsWith(s))) return "mon";
  if (["tue", "ter", "terca"].some((x) => s.startsWith(x) || x.startsWith(s))) return "tue";
  if (["wed", "qua", "quarta"].some((x) => s.startsWith(x) || x.startsWith(s))) return "wed";
  if (["thu", "qui", "quinta"].some((x) => s.startsWith(x) || x.startsWith(s))) return "thu";
  if (["fri", "sex", "sexta"].some((x) => s.startsWith(x) || x.startsWith(s))) return "fri";
  if (["sat", "sab", "sabado"].some((x) => s.startsWith(x) || x.startsWith(s))) return "sat";
  if (["sun", "dom", "domingo"].some((x) => s.startsWith(x) || x.startsWith(s))) return "sun";
  return s;
}

function normalizeScheduleTimeForComparison(raw: unknown): string {
  const trimmed = String(raw ?? "").trim().toLowerCase();
  if (!trimmed) return "";
  const match = trimmed.match(/(\d{1,2}):(\d{2})/);
  if (!match) return "";
  return `${String(match[1] ?? "").padStart(2, "0")}:${String(match[2] ?? "").padStart(2, "0")}`;
}

function weekdayShortFromLocalDate(localDate: string, timeZone: string): string {
  const [y, m, d] = String(localDate ?? "").split("-").map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return "";
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1, 12, 0, 0));
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short" }).format(dt).toLowerCase().slice(0, 3);
  } catch {
    return "";
  }
}

function formatRecurringCardTime(raw: unknown): string {
  const value = String(raw ?? "").trim();
  if (!value) return "";
  if (/h$/i.test(value)) return value;
  return `${value.replace(/h$/i, "").trim()}h`;
}

function resolveRecurringOccurrenceComparableMs(params: {
  startAt?: unknown;
  localDate?: unknown;
  time?: unknown;
  timeZone: string;
}): number | null {
  const startAt = String(params.startAt ?? "").trim();
  if (startAt) {
    const parsed = new Date(startAt).getTime();
    if (Number.isFinite(parsed)) return parsed;
  }

  const localDate = String(params.localDate ?? "").trim();
  const time = normalizeScheduleTimeForComparison(params.time);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(localDate) || !time) return null;

  try {
    return new Date(
      zonedDateTimeToUtcIso({
        date: localDate,
        time,
        timeZone: params.timeZone,
      }),
    ).getTime();
  } catch {
    return null;
  }
}

function getValidStoredNextRecurringOccurrence(lead: AtendimentoLeadListItem): {
  leadDate: string;
  leadTime: string;
  professorDate: string;
  professorTime: string;
  weekdayLabel: string;
} | null {
  const leadDate = String((lead as any)?.recurring_class_next_lead_date ?? "").trim();
  const leadTime = String((lead as any)?.recurring_class_next_lead_time ?? "").trim();
  const professorDate = String((lead as any)?.recurring_class_next_professor_date ?? "").trim();
  const professorTime = String((lead as any)?.recurring_class_next_professor_time ?? "").trim();
  const weekdayLabel = String((lead as any)?.recurring_class_next_weekday_label ?? "").trim();
  const effectiveLeadTz = deriveLeadEffectiveTimeZone(lead);

  const storedProfessorMs = resolveRecurringOccurrenceComparableMs({
    startAt: (lead as any)?.recurring_class_next_professor_start_at,
    localDate: professorDate || leadDate,
    time:
      professorTime ||
      (lead as any)?.recurring_class_professor_time ||
      leadTime ||
      (lead as any)?.recurring_class_lead_time,
    timeZone: ATENDIMENTO_PROFESSOR_TIME_ZONE,
  });
  const storedLeadMs = resolveRecurringOccurrenceComparableMs({
    startAt: (lead as any)?.recurring_class_next_lead_start_at,
    localDate: leadDate || professorDate,
    time:
      leadTime ||
      (lead as any)?.recurring_class_lead_time ||
      professorTime ||
      (lead as any)?.recurring_class_professor_time,
    timeZone: effectiveLeadTz,
  });

  const anchorProfessorMs = resolveRecurringOccurrenceComparableMs({
    startAt: (lead as any)?.recurring_class_first_class_at,
    localDate: (lead as any)?.recurring_class_professor_date,
    time:
      (lead as any)?.recurring_class_professor_time ??
      (lead as any)?.recurring_class_lead_time,
    timeZone: ATENDIMENTO_PROFESSOR_TIME_ZONE,
  });
  const anchorLeadMs = resolveRecurringOccurrenceComparableMs({
    localDate:
      (lead as any)?.recurring_class_lead_date ??
      (lead as any)?.recurring_class_professor_date,
    time:
      (lead as any)?.recurring_class_lead_time ??
      (lead as any)?.recurring_class_professor_time,
    timeZone: effectiveLeadTz,
  });

  const hasStoredOccurrence = Boolean(leadDate || professorDate);
  if (!hasStoredOccurrence) return null;

  const staleAgainstProfessorAnchor =
    storedProfessorMs != null &&
    anchorProfessorMs != null &&
    storedProfessorMs < anchorProfessorMs;
  const staleAgainstLeadAnchor =
    storedLeadMs != null &&
    anchorLeadMs != null &&
    storedLeadMs < anchorLeadMs;
  const staleAgainstProfessorDate =
    Boolean(professorDate) &&
    Boolean(String((lead as any)?.recurring_class_professor_date ?? "").trim()) &&
    professorDate < String((lead as any)?.recurring_class_professor_date ?? "").trim();
  const staleAgainstLeadDate =
    Boolean(leadDate) &&
    Boolean(String((lead as any)?.recurring_class_lead_date ?? "").trim()) &&
    leadDate < String((lead as any)?.recurring_class_lead_date ?? "").trim();

  if (
    staleAgainstProfessorAnchor ||
    staleAgainstLeadAnchor ||
    staleAgainstProfessorDate ||
    staleAgainstLeadDate
  ) {
    return null;
  }

  return {
    leadDate,
    leadTime,
    professorDate,
    professorTime,
    weekdayLabel,
  };
}

function resolveRecurringOccurrenceSearchFromLead(
  lead: AtendimentoLeadListItem,
): Date {
  const effectiveLeadTz = deriveLeadEffectiveTimeZone(lead);
  const candidateMs = [
    resolveRecurringOccurrenceComparableMs({
      startAt: (lead as any)?.recurring_class_first_class_at,
      timeZone: ATENDIMENTO_PROFESSOR_TIME_ZONE,
    }),
    resolveRecurringOccurrenceComparableMs({
      localDate: (lead as any)?.recurring_class_professor_date,
      time:
        (lead as any)?.recurring_class_professor_time ??
        (lead as any)?.recurring_class_lead_time,
      timeZone: ATENDIMENTO_PROFESSOR_TIME_ZONE,
    }),
    resolveRecurringOccurrenceComparableMs({
      localDate:
        (lead as any)?.recurring_class_lead_date ??
        (lead as any)?.recurring_class_professor_date,
      time:
        (lead as any)?.recurring_class_lead_time ??
        (lead as any)?.recurring_class_professor_time,
      timeZone: effectiveLeadTz,
    }),
  ].filter((value): value is number => Number.isFinite(value));

  const bestAnchorMs =
    candidateMs.length > 0 ? Math.max(...candidateMs) : null;

  return resolveRecurringOccurrenceSearchFromDate({
    firstClassAt:
      bestAnchorMs != null ? new Date(bestAnchorMs).toISOString() : null,
  });
}

function buildRecurringSavedScheduleDisplayInfo(
  lead: AtendimentoLeadListItem,
): {
  weekdayWithDate: string;
  time: string;
  leadDateRaw: string;
  leadTimeRaw: string;
  professorDateRaw: string;
  professorTimeRaw: string;
} | null {
  const effectiveLeadTz = deriveLeadEffectiveTimeZone(lead);
  const professorDateRaw = String((lead as any)?.recurring_class_professor_date ?? "").trim();
  const professorTimeRaw = String(
    (lead as any)?.recurring_class_professor_time ??
      (lead as any)?.recurring_class_lead_time ??
      "",
  ).trim();
  const storedLeadDateRaw = String((lead as any)?.recurring_class_lead_date ?? "").trim();
  const storedLeadTimeRaw = String(
    (lead as any)?.recurring_class_lead_time ??
      (lead as any)?.recurring_class_professor_time ??
      "",
  ).trim();

  let leadDateRaw = storedLeadDateRaw;
  let leadTimeRaw = storedLeadTimeRaw;
  if ((!leadDateRaw || !leadTimeRaw) && professorDateRaw && professorTimeRaw) {
    try {
      const utcIso = zonedDateTimeToUtcIso({
        date: professorDateRaw,
        time: normalizeScheduleTimeForComparison(professorTimeRaw) || professorTimeRaw,
        timeZone: ATENDIMENTO_PROFESSOR_TIME_ZONE,
      });
      leadDateRaw = leadDateRaw || extractLocalDateFromUtcIso(utcIso, effectiveLeadTz);
      leadTimeRaw = leadTimeRaw || extractLocalTimeFromUtcIso(utcIso, effectiveLeadTz);
    } catch {}
  }

  const displayDateRaw = String(leadDateRaw || professorDateRaw).trim();
  const displayTimeRaw = String(leadTimeRaw || storedLeadTimeRaw || professorTimeRaw).trim();
  if (!displayDateRaw || !displayTimeRaw) return null;

  const [, mm, dd] = displayDateRaw.split("-");
  const shortDm = mm && dd ? `${dd}/${mm}` : displayDateRaw;
  const savedWeekdayLabel = String((lead as any)?.recurring_class_weekday_label ?? "").trim();
  const cleanWdLabel = (() => {
    const s = savedWeekdayLabel.trim();
    if (s) {
      const withoutOldDate = s.replace(/\s*\(\s*\d{1,2}\s*[\/\-]\s*\d{1,2}\s*\)\s*$/g, "").trim();
      if (withoutOldDate) return withoutOldDate;
      return s;
    }
    const wdShort = weekdayShortFromLocalDate(displayDateRaw, effectiveLeadTz);
    const toPTLong: Record<string, string> = {
      mon: "Segunda-feira", tue: "Terça-feira", wed: "Quarta-feira", thu: "Quinta-feira",
      fri: "Sexta-feira", sat: "Sábado", sun: "Domingo",
    };
    return toPTLong[wdShort] || "";
  })();

  return {
    weekdayWithDate: cleanWdLabel ? `${cleanWdLabel} (${shortDm})` : shortDm,
    time: formatRecurringCardTime(displayTimeRaw),
    leadDateRaw: displayDateRaw,
    leadTimeRaw: displayTimeRaw,
    professorDateRaw: professorDateRaw || displayDateRaw,
    professorTimeRaw: professorTimeRaw || displayTimeRaw,
  };
}

function buildRecurringScheduleDisplayInfo(
  lead: AtendimentoLeadListItem
): {
  weekdayWithDate: string;
  time: string;
  leadDateRaw: string;
  leadTimeRaw: string;
  professorDateRaw: string;
  professorTimeRaw: string;
} | null {
  const savedScheduleInfo = buildRecurringSavedScheduleDisplayInfo(lead);
  if (!isLeadMatriculaConcluida(lead) && savedScheduleInfo) {
    return savedScheduleInfo;
  }
  const storedNextOccurrence = getValidStoredNextRecurringOccurrence(lead);
  const storedNextLeadLocal = String(storedNextOccurrence?.leadDate ?? "").trim();
  const storedNextProfessorLocal = String(storedNextOccurrence?.professorDate ?? "").trim();
  const storedNextLocal = String(storedNextLeadLocal || storedNextProfessorLocal || "").trim();
  const storedNextLeadTime = String(storedNextOccurrence?.leadTime ?? "").trim();
  const storedNextProfessorTime = String(storedNextOccurrence?.professorTime ?? "").trim();
  const storedNextTime = String(storedNextLeadTime || storedNextProfessorTime || "").trim();
  const storedWeekdayLabel = String(storedNextOccurrence?.weekdayLabel ?? "").trim();
  const baseProfessorTimeRaw = String(
    (lead as any)?.recurring_class_professor_time ?? (lead as any)?.recurring_class_lead_time ?? "",
  ).trim();
  const baseLeadTimeRaw = String(
    (lead as any)?.recurring_class_lead_time ?? (lead as any)?.recurring_class_professor_time ?? "",
  ).trim();
  if (storedNextLocal) {
    const [, mm, dd] = storedNextLocal.split("-");
    const shortDm = mm && dd ? `${dd}/${mm}` : storedNextLocal;
    const wdWithDate = storedWeekdayLabel ? `${storedWeekdayLabel} (${shortDm})` : "";
    const cleanTime = formatRecurringCardTime(storedNextLeadTime || storedNextTime || baseLeadTimeRaw);
    return {
      weekdayWithDate: wdWithDate,
      time: cleanTime,
      leadDateRaw: storedNextLeadLocal || storedNextProfessorLocal,
      leadTimeRaw: storedNextLeadTime || baseLeadTimeRaw || storedNextProfessorTime,
      professorDateRaw: storedNextProfessorLocal || storedNextLeadLocal,
      professorTimeRaw: storedNextProfessorTime || baseProfessorTimeRaw || storedNextLeadTime,
    };
  }

  // Campos da recorrência
  const wdRaw = String((lead as any)?.recurring_class_weekday ?? "").trim();
  const wdLabelRaw = String((lead as any)?.recurring_class_weekday_label ?? "").trim();
  const tmRaw = baseLeadTimeRaw;
  const tz = deriveLeadEffectiveTimeZone(lead);
  const normalizedWeekday = normalizeRecurringWeekdayToken(wdRaw || wdLabelRaw);
  if (!["mon", "tue", "wed", "thu", "fri", "sat", "sun"].includes(normalizedWeekday)) return null;

  const displayFromDate = resolveRecurringOccurrenceSearchFromLead(lead);
  const displayOccurrence = calculateDisplayRecurringOccurrence({
    weekday: normalizedWeekday as "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun",
    professorTimeHHMM:
      normalizeScheduleTimeForComparison(
        (lead as any)?.recurring_class_professor_time ??
          (lead as any)?.recurring_class_lead_time,
      ) || normalizeScheduleTimeForComparison(tmRaw),
    professorTimeZone: ATENDIMENTO_PROFESSOR_TIME_ZONE,
    leadTimeZone: tz,
    leadTimeHHMM: normalizeScheduleTimeForComparison(tmRaw),
    fromDate: displayFromDate,
    lastNotifiedOccurrenceStartAt: String(
      (lead as any)?.recurring_class_last_notified_occurrence_start_at ?? "",
    ).trim(),
    studentNotificationSentAt: String(
      (lead as any)?.recurring_class_student_start_notification_sent_at ?? "",
    ).trim(),
    attendantNotificationSentAt: String(
      (lead as any)?.recurring_class_attendant_start_notification_sent_at ?? "",
    ).trim(),
  });
  const nextLocal = String(
    displayOccurrence?.leadDate ?? displayOccurrence?.professorDate ?? "",
  ).trim();
  if (!nextLocal) return null;

  const [, mm, dd] = nextLocal.split("-");
  const shortDm = `${dd}/${mm}`;

  // Monta "Quarta-feira (07/10)" a partir do label salvo, ou fallback:
  const cleanWdLabel = (() => {
    // Se existe label salvo em pt-BR, remove qualquer data antiga em parênteses (ex.: "(30/09)")
    const s = (wdLabelRaw || "").trim();
    if (s) {
      const withoutOldDate = s.replace(/\s*\(\s*\d{1,2}\s*[\/\-]\s*\d{1,2}\s*\)\s*$/g, "").trim();
      if (withoutOldDate) return withoutOldDate;
      return s;
    }
    // Fallback via weekdayShortInTz → pt-BR longo
    const wdShort = weekdayShortFromLocalDate(nextLocal, tz);
    const toPTLong: Record<string, string> = {
      mon: "Segunda-feira", tue: "Terça-feira", wed: "Quarta-feira", thu: "Quinta-feira",
      fri: "Sexta-feira", sat: "Sábado", sun: "Domingo",
    };
    return toPTLong[wdShort] || "";
  })();
  const wdWithDate = cleanWdLabel ? `${cleanWdLabel} (${shortDm})` : "";

  const cleanTime = formatRecurringCardTime(displayOccurrence?.leadTime ?? tmRaw);

  return {
    weekdayWithDate: wdWithDate,
    time: cleanTime,
    leadDateRaw: String(displayOccurrence?.leadDate ?? displayOccurrence?.professorDate ?? "").trim(),
    leadTimeRaw: String(displayOccurrence?.leadTime ?? tmRaw).trim(),
    professorDateRaw: String(displayOccurrence?.professorDate ?? displayOccurrence?.leadDate ?? "").trim(),
    professorTimeRaw: String(
      displayOccurrence?.professorTime ??
        (lead as any)?.recurring_class_professor_time ??
        (lead as any)?.recurring_class_lead_time ??
        "",
    ).trim(),
  };
}

function buildRecurringNextOccurrenceNiceLabel(
  lead: AtendimentoLeadListItem
): { weekdayWithDate: string; time: string } | null {
  const recurringInfo = buildRecurringScheduleDisplayInfo(lead);
  if (!recurringInfo) return null;
  return {
    weekdayWithDate: recurringInfo.weekdayWithDate,
    time: recurringInfo.time,
  };
}

function buildRecurringScheduleCardLabel(lead: AtendimentoLeadListItem): string {
  const nextOccurrence = buildRecurringNextOccurrenceNiceLabel(lead);
  if (nextOccurrence?.weekdayWithDate && nextOccurrence.time) {
    return `${nextOccurrence.weekdayWithDate} às ${nextOccurrence.time}`;
  }
  if (nextOccurrence?.weekdayWithDate) {
    return nextOccurrence.weekdayWithDate;
  }

  const wdRaw = String((lead as any)?.recurring_class_weekday ?? "").trim();
  const wdLabelRaw = String((lead as any)?.recurring_class_weekday_label ?? "").trim();
  const wd = (wdLabelRaw || wdRaw).toLowerCase();
  const toPT: Record<string, string> = {
    mon: "Segunda-feira", tue: "Terça-feira", wed: "Quarta-feira", thu: "Quinta-feira",
    fri: "Sexta-feira", sat: "Sábado", sun: "Domingo",
    segunda: "Segunda-feira", terca: "Terça-feira", "terça": "Terça-feira",
    quarta: "Quarta-feira", quinta: "Quinta-feira", sexta: "Sexta-feira",
    sabado: "Sábado", "sábado": "Sábado", domingo: "Domingo",
    seg: "Segunda-feira", ter: "Terça-feira", qua: "Quarta-feira",
    qui: "Quinta-feira", sex: "Sexta-feira", sab: "Sábado", dom: "Domingo",
  };
  const wdNice = toPT[wd] || wdLabelRaw || wdRaw.toUpperCase();
  const t = String(
    (lead as any)?.recurring_class_professor_time ??
      (lead as any)?.recurring_class_lead_time ??
      "",
  ).trim();
  if (!wdNice && !t) return "Horário recorrente ainda não definido pelo aluno no link de matrícula.";
  if (wdNice && !t) return `${wdNice} — horário ainda não definido.`;
  if (!wdNice && t) return `Horário: ${t} — dia da semana ainda não definido.`;
  return `${wdNice} às ${t}h`;
}

function buildRecurringPendingScheduleCardMeta(
  lead: AtendimentoLeadListItem,
): { title: string; body: string } | null {
  const meta = buildRecurringMetaForVisaoGeral(lead);
  if (!meta) return null;
  if (meta.title === "Falta horário recorrente") {
    return {
      title: "Aguardando horário recorrente",
      body: meta.body,
    };
  }
  if (meta.title === "Falta dia recorrente" || meta.title === "Falta dia da semana recorrente") {
    return {
      title: "Aguardando dia recorrente",
      body: meta.body,
    };
  }
  if (meta.title === "Falta Dia e Horário Recorrentes" || meta.title === "Falta dia e horário recorrentes") {
    return {
      title: "Aguardando dia e horário recorrente",
      body: meta.body,
    };
  }
  return null;
}

function buildExperimentalMetaForList(lead: AtendimentoLeadListItem): { label: string; tone: "success" | "warning" | "default" } {
  // ============================================================
  // GATE: DECISÃO PRINCIPAL RECORRENTE vs EXPERIMENTAL
  // (Deve bater 100% com a decisão do card da Visão Geral no
  // buildRecurringMetaForVisaoGeral)
  // ============================================================
  const gStepRaw = Number((lead as any)?.recurring_registration_step ?? NaN);
  const gHasStep = Number.isFinite(gStepRaw) && gStepRaw >= 1;
  const gHasPass = Boolean((lead as any)?.recurring_registration_password) || Boolean(String((lead as any)?.signup_password_raw_temp ?? "").trim());
  const gPs = String((lead as any)?.payment_status ?? "").trim().toLowerCase();
  const gPayConfirmedAtRaw = String((lead as any)?.payment_confirmed_at ?? "").trim();
  const gSt = String(lead.status ?? "").trim().toLowerCase();
  const gRecurringGroupPairId = String((lead as any)?.recurring_class_group_pair_id ?? "").trim();
  const gRecurringGroupStatus = String((lead as any)?.recurring_class_group_status ?? "").trim().toLowerCase();
  const gRecurringGroupAssigned = Boolean(gRecurringGroupPairId && gRecurringGroupStatus !== "removed");
  const gRecurringManualConfigStarted = hasLeadRecurringManualConfigSignal(lead);
  const gPayConfirmedGlobal =
    gPs === "confirmado" || gPs === "matriculado" || gPs === "pago" ||
    gSt === "matriculado" || gSt === "matricula_confirmada" ||
    Boolean(gPayConfirmedAtRaw && gPayConfirmedAtRaw !== "null");
  const gRecurringTrulyStarted =
    gHasStep || gHasPass || gPayConfirmedGlobal || gRecurringGroupAssigned || gRecurringManualConfigStarted;
  const gRecurringWeekdayRaw = String((lead as any)?.recurring_class_weekday ?? (lead as any)?.recurring_class_weekday_label ?? "").trim();
  const gRecurringWeekdayOk = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"].includes(String(gRecurringWeekdayRaw.toLowerCase().slice(0, 3)) === "seg" ? "mon"
    : String(gRecurringWeekdayRaw.toLowerCase().slice(0, 3)) === "ter" ? "tue"
    : String(gRecurringWeekdayRaw.toLowerCase().slice(0, 3)) === "qua" ? "wed"
    : String(gRecurringWeekdayRaw.toLowerCase().slice(0, 3)) === "qui" ? "thu"
    : String(gRecurringWeekdayRaw.toLowerCase().slice(0, 3)) === "sex" ? "fri"
    : String(gRecurringWeekdayRaw.toLowerCase().slice(0, 3)) === "sab" ? "sat"
    : String(gRecurringWeekdayRaw.toLowerCase().slice(0, 3)) === "dom" ? "sun"
    : String(gRecurringWeekdayRaw.toLowerCase().trim()));
  const gRecurringLeadTimeRaw = String((lead as any)?.recurring_class_lead_time ?? (lead as any)?.recurring_class_professor_time ?? "").trim();
  const gRecurringTimeOk = Boolean(gRecurringLeadTimeRaw);

  // Helpers locais (recorrente / experimental compartilham)
  const addDaysLocal = (localDate: string, days: number): string => {
    const [y, m, d] = localDate.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
    dt.setUTCDate(dt.getUTCDate() + days);
    const yy = dt.getUTCFullYear();
    const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(dt.getUTCDate()).padStart(2, "0");
    return `${yy}-${mm}-${dd}`;
  };
  const todayLocalInTz = (tz: string): string => {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
    const map: Record<string, string> = {};
    parts.forEach((p: any) => { map[p.type] = p.value; });
    return `${map.year || ""}-${map.month || ""}-${map.day || ""}`;
  };
  const weekdayShortInTz = (localDate: string, tz: string): string => {
    const [y, m, d] = localDate.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
    return new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short" }).format(dt).toLowerCase().slice(0, 3);
  };
  const normalizeWeekday = (w: unknown): string => {
    const s = String(w ?? "").trim().toLowerCase().slice(0, 3);
    if (!s) return "";
    if (["mon", "seg", "segunda"].some((x) => s.startsWith(x) || x.startsWith(s))) return "mon";
    if (["tue", "ter", "terca"].some((x) => s.startsWith(x) || x.startsWith(s))) return "tue";
    if (["wed", "qua", "quarta"].some((x) => s.startsWith(x) || x.startsWith(s))) return "wed";
    if (["thu", "qui", "quinta"].some((x) => s.startsWith(x) || x.startsWith(s))) return "thu";
    if (["fri", "sex", "sexta"].some((x) => s.startsWith(x) || x.startsWith(s))) return "fri";
    if (["sat", "sab", "sabado"].some((x) => s.startsWith(x) || x.startsWith(s))) return "sat";
    if (["sun", "dom", "domingo"].some((x) => s.startsWith(x) || x.startsWith(s))) return "sun";
    return s;
  };
  const computeNextWeekdayFromToday = (targetWdRaw: string, tz: string, anchorDate?: string): string | null => {
    const target = normalizeWeekday(targetWdRaw);
    if (!["mon", "tue", "wed", "thu", "fri", "sat", "sun"].includes(target)) return null;
    const startLocal = anchorDate && /^\d{4}-\d{2}-\d{2}$/.test(anchorDate) ? anchorDate : todayLocalInTz(tz);
    for (let i = 0; i <= 14; i++) {
      const candidate = addDaysLocal(startLocal, i);
      if (weekdayShortInTz(candidate, tz) === target) return candidate;
    }
    return null;
  };
  const isLocalDatePast = (localDate: string, tz: string): boolean => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(localDate)) return false;
    return localDate < todayLocalInTz(tz);
  };

  const leadEffectiveTz = deriveLeadEffectiveTimeZone(lead);
  const formatDateNice = (local: string, hmRaw: string): string => {
    const dmy = formatAtendimentoDate(local);
    const hm = String(hmRaw).replace(/h/gi, "").trim();
    return `Aula em: ${dmy}, ${hm}h`;
  };

  const savedScheduleInfo = buildRecurringSavedScheduleDisplayInfo(lead);
  if (gRecurringTrulyStarted && gRecurringWeekdayOk && gRecurringTimeOk && !gPayConfirmedGlobal && savedScheduleInfo) {
    return {
      label: formatDateNice(savedScheduleInfo.leadDateRaw, savedScheduleInfo.leadTimeRaw),
      tone: "success",
    };
  }

  // ============================================================
  // CASO RECORRENTE (prioridade máxima para bater Visão Geral)
  // Se o aluno entrou no fluxo recorrente e tem dia/hora OK,
  // SEMPRE exibe a recorrência calculada a partir de hoje,
  // IGUAL ao card azul da Visão Geral.
  // ============================================================
  if (gRecurringTrulyStarted && gRecurringWeekdayOk && gRecurringTimeOk) {
    const storedNextOccurrence = getValidStoredNextRecurringOccurrence(lead);
    const storedNextLocal = String(
      storedNextOccurrence?.leadDate ??
        storedNextOccurrence?.professorDate ??
        "",
    ).trim();
    const storedNextTime = String(
      storedNextOccurrence?.leadTime ??
        storedNextOccurrence?.professorTime ??
        "",
    ).trim();
    const displayOccurrence =
      storedNextLocal && storedNextTime
        ? {
            leadDate: storedNextLocal,
            professorDate: String(
              storedNextOccurrence?.professorDate ?? storedNextLocal,
            ).trim(),
            leadTime: storedNextTime,
            weekdayLabel: String(
              storedNextOccurrence?.weekdayLabel ??
                (lead as any)?.recurring_class_weekday_label ??
                "",
            ).trim(),
          }
        : calculateDisplayRecurringOccurrence({
            weekday: normalizeWeekday(gRecurringWeekdayRaw) as "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun",
            professorTimeHHMM:
              normalizeScheduleTimeForComparison(
                (lead as any)?.recurring_class_professor_time ??
                  (lead as any)?.recurring_class_lead_time,
              ) || normalizeScheduleTimeForComparison(gRecurringLeadTimeRaw),
            professorTimeZone: ATENDIMENTO_PROFESSOR_TIME_ZONE,
            leadTimeZone: leadEffectiveTz,
            leadTimeHHMM: normalizeScheduleTimeForComparison(gRecurringLeadTimeRaw),
            fromDate: resolveRecurringOccurrenceSearchFromLead(lead),
            lastNotifiedOccurrenceStartAt: String(
              (lead as any)?.recurring_class_last_notified_occurrence_start_at ?? "",
            ).trim(),
            studentNotificationSentAt: String(
              (lead as any)?.recurring_class_student_start_notification_sent_at ?? "",
            ).trim(),
            attendantNotificationSentAt: String(
              (lead as any)?.recurring_class_attendant_start_notification_sent_at ?? "",
            ).trim(),
          });
    const nextLocal = String(
      displayOccurrence?.leadDate ?? displayOccurrence?.professorDate ?? "",
    ).trim();
    const nextTime = String(displayOccurrence?.leadTime ?? gRecurringLeadTimeRaw).trim();
    if (nextLocal && nextTime) {
      return { label: formatDateNice(nextLocal, nextTime), tone: "success" };
    }
  }

  if (gRecurringTrulyStarted && (!gRecurringWeekdayOk || !gRecurringTimeOk)) {
    if (!gRecurringWeekdayOk && !gRecurringTimeOk) {
      return { label: "Falta dia e horário", tone: "warning" };
    }
    if (gRecurringWeekdayOk && !gRecurringTimeOk) {
      return { label: "Falta horário", tone: "warning" };
    }
    return { label: "Falta dia", tone: "warning" };
  }

  // ============================================================
  // CASO EXPERIMENTAL (se não for recorrente)
  // 1ª PRIORIDADE: flat fields (atualizados no Reagendar, sempre)
  // 2ª: bookingObj (experimental_class_booking)
  // 3ª: future_experimental_class_booking
  //
  // Cascata de dados PROFESSOR primeiro, converte para TZ do aluno;
  // se falhar, cascata ALUNO direto.
  // ============================================================
  const booking = lead.experimental_class_booking;
  const bookingStatus = String(booking?.status ?? "").trim().toLowerCase();
  const bookingHasId = Boolean(String(booking?.id ?? "").trim());
  const bookingSourceRaw = String(booking?.source ?? "").trim().toLowerCase();
  const bookingIsNotDraft = bookingHasId && bookingSourceRaw !== "draft";
  const latestCancelledAt = String((lead as any)?.latest_experimental_class_cancelled_at ?? "").trim();
  const hasLatestCancelledMarker = Boolean(latestCancelledAt && latestCancelledAt !== "null");
  const futureExp = (lead as any)?.future_experimental_class_booking ?? null;
  const futureExpStatus = String(futureExp?.status ?? "").trim().toLowerCase();
  const hasFutureExp = Boolean(futureExp && futureExpStatus !== "cancelled");

  // Flat fields (1ª prioridade, sempre atualizados após reagendamento)
  const leadFlatProfDate = hasLatestCancelledMarker
    ? ""
    : String((lead as any)?.experimental_class_professor_date ?? "").slice(0, 10).trim();
  const leadFlatProfTime = hasLatestCancelledMarker
    ? ""
    : String((lead as any)?.experimental_class_professor_time ?? "").trim();
  const leadFlatLeadDate = hasLatestCancelledMarker
    ? ""
    : String((lead as any)?.experimental_class_lead_date ?? "").trim();
  const leadFlatLeadTime = hasLatestCancelledMarker
    ? ""
    : String((lead as any)?.experimental_class_lead_time ?? "").trim();

  // BookingObj (2ª prioridade, reserva existente atual)
  const bookingObj = booking ?? null;
  const bookingProfDate = (bookingObj && bookingHasId && bookingIsNotDraft && bookingStatus !== "cancelled")
    ? String((bookingObj as any)?.professor_date ?? "").slice(0, 10).trim()
    : "";
  const bookingProfTime = (bookingObj && bookingHasId && bookingIsNotDraft && bookingStatus !== "cancelled")
    ? String((bookingObj as any)?.professor_time ?? "").trim()
    : "";
  const bookingLeadDate = (bookingObj && bookingHasId && bookingIsNotDraft && bookingStatus !== "cancelled")
    ? String((bookingObj as any)?.lead_date ?? "").trim()
    : "";
  const bookingLeadTime = (bookingObj && bookingHasId && bookingIsNotDraft && bookingStatus !== "cancelled")
    ? String((bookingObj as any)?.lead_time ?? "").trim()
    : "";

  // Future booking (3ª prioridade, reserva nova ainda não confirmada)
  const futureBookingProfDate = hasFutureExp
    ? String((futureExp as any)?.professor_date ?? "").slice(0, 10).trim()
    : "";
  const futureBookingProfTime = hasFutureExp
    ? String((futureExp as any)?.professor_time ?? "").trim()
    : "";
  const futureBookingLeadDate = hasFutureExp
    ? String((futureExp as any)?.lead_date ?? "").trim()
    : "";
  const futureBookingLeadTime = hasFutureExp
    ? String((futureExp as any)?.lead_time ?? "").trim()
    : "";

  // Cascata PROFESSOR (1ª prioridade flat fields)
  const bestProfDate = leadFlatProfDate || bookingProfDate || futureBookingProfDate;
  const bestProfTime = leadFlatProfTime || bookingProfTime || futureBookingProfTime;
  // Cascata ALUNO (1ª prioridade flat fields)
  const bestLeadDate = leadFlatLeadDate || bookingLeadDate || futureBookingLeadDate;
  const bestLeadTime = leadFlatLeadTime || bookingLeadTime || futureBookingLeadTime;

  // Tenta converter PROFESSOR → ALUNO (melhor precisão)
  let dateRawOk = "";
  let timeRawOk = "";
  if (bestProfDate && bestProfTime) {
    try {
      const utcIso = zonedDateTimeToUtcIso({
        date: bestProfDate,
        time: bestProfTime,
        timeZone: ATENDIMENTO_PROFESSOR_TIME_ZONE,
      });
      if (utcIso) {
        dateRawOk = extractLocalDateFromUtcIso(utcIso, leadEffectiveTz);
        timeRawOk = extractLocalTimeFromUtcIso(utcIso, leadEffectiveTz);
      }
    } catch {
      dateRawOk = "";
      timeRawOk = "";
    }
  }
  // Se a conversão TZ falhar, usa cascata ALUNO direto (flat fields primeiro)
  if (!dateRawOk || !timeRawOk) {
    dateRawOk = bestLeadDate;
    timeRawOk = bestLeadTime;
  }

  // Experimental: se tem data OK, exibe. Se passou e NÃO for recorrente, só exibe a data
  // como fallback (não avança recorrência — esse caminho é só experimental puro).
  if (dateRawOk && timeRawOk) {
    const timeForLabel = timeRawOk;
    return { label: formatDateNice(dateRawOk, timeForLabel), tone: "success" };
  }

  // Avisos básicos (não recorrente)
  const stateRaw = String((lead as any)?.state ?? "").trim();
  const cityRaw = String((lead as any)?.city ?? "").trim();
  if (!stateRaw && !cityRaw) return { label: "Falta estado e cidade", tone: "warning" };
  if (stateRaw && !cityRaw) return { label: "Falta cidade", tone: "warning" };
  if (!stateRaw && cityRaw) return { label: "Falta estado", tone: "warning" };
  const recurringTimeRawAlt = String((lead as any)?.recurring_class_professor_time ?? (lead as any)?.recurring_class_lead_time ?? "").trim();
  if (!gRecurringWeekdayOk && !Boolean(recurringTimeRawAlt) && !hasFutureExp && !dateRawOk && !timeRawOk) {
    return { label: "Falta dia e horário", tone: "warning" };
  }
  if (!gRecurringWeekdayOk && !Boolean(recurringTimeRawAlt) && !hasFutureExp && dateRawOk && !timeRawOk) {
    return { label: "Falta horário", tone: "warning" };
  }
  if (!gRecurringWeekdayOk && !Boolean(recurringTimeRawAlt) && !hasFutureExp && !dateRawOk && timeRawOk) {
    return { label: "Falta dia", tone: "warning" };
  }
  return { label: "Novo registro", tone: "default" };
}

function buildRecurringMetaForVisaoGeral(lead: AtendimentoLeadListItem): { title: string; body: string; tone: "warning" | "success" | "default" | "info" } | null {
  const recurringGroupPairId = String((lead as any)?.recurring_class_group_pair_id ?? "").trim();
  const recurringGroupStatus = String((lead as any)?.recurring_class_group_status ?? "")
    .trim()
    .toLowerCase();
  const leadStatusRaw = String((lead as any)?.status ?? "").trim().toLowerCase();
  const funnelRaw = String((lead as any)?.funnel_stage ?? "").trim().toLowerCase();
  const autoConvertedByRecurringGroup =
    Boolean(recurringGroupPairId) &&
    recurringGroupStatus === "assigned" &&
    (leadStatusRaw === "aluno" || funnelRaw === "aluno_recorrente_cadastrado");
  if (autoConvertedByRecurringGroup) {
    return {
      title: "Matrícula concluída",
      body: "Registro convertido automaticamente em aluno ao entrar na turma recorrente.",
      tone: "success",
    };
  }

  // ============================================================
  // GUARD: RODAR NOVA SEQUENCIA ESTRITA RECORRENTE SÓ SE O
  // CADASTRO DE MATRICULA REALMENTE FOI INICIADO PELO USUARIO.
  //
  // "Iniciado pelo usuário" = PASSOU PELO REGISTRO INICIAL do link
  // de matrícula (etapa CONTA / criar senha / passo 1 de 7), o que
  // significa que ELE MESMO preencheu a senha e Clicou em AVANÇAR.
  //
  // SINAIS EXATOS e NÃO AMBÍGUOS disso são (AMBOS confirmam que ele
  // chegou ao menos no Passo 1 e confirmou registro inicial):
  //   - recurring_registration_step >= 1
  //   - recurring_registration_password OU signup_password_raw_temp
  //     gravados.
  //
  // NÃO USAR NENHUM OUTRO SINAL (dia, horário, recurring_class_status,
  // contrato, pagamento). Esses outros campos podem estar vazios ou
  // preenchidos por FLUXOS ANTIGOS (atendimento manual, booking, etc)
  // que NÃO REPRESENTAM o aluno ter passado pelo registro inicial
  // do link de matrícula. Com eles no gate, leads EM FASE EXPERIMENTAL
  // (como Alexandre Meneses do print) eram erroneamente jogados na
  // view recorrente e aparecia "Falta Dia e Horário Recorrentes" azul
  // sem ele nunca ter sequer criado uma senha no link.
  //
  // Se NENHUM dos dois sinais acima estiver presente:
  //   -> FASE EXPERIMENTAL PURA / NUNCA ABRIU O LINK DE MATRICULA.
  //   -> Comportamento 100% IGUAL a como era ANTES de qualquer uma
  //      dessas ultimas alteracoes. Nada de etapas novas, nada de
  //      cores novas, nada de recorrente.
  // ============================================================
  const stepRaw = Number((lead as any)?.recurring_registration_step ?? NaN);
  const hasStep = Number.isFinite(stepRaw) && stepRaw >= 1;
  const hasPass = Boolean((lead as any)?.recurring_registration_password) || Boolean(String((lead as any)?.signup_password_raw_temp ?? "").trim());
  const wdRaw = String((lead as any)?.recurring_class_weekday ?? "").trim();

  const ps = String((lead as any)?.payment_status ?? "").trim().toLowerCase();
  const payConfirmedAtRaw = String((lead as any)?.payment_confirmed_at ?? "").trim();
  const st = String(lead.status ?? "").trim().toLowerCase();
  const payConfirmedGlobal =
    ps === "confirmado" ||
    ps === "matriculado" ||
    ps === "pago" ||
    st === "matriculado" ||
    st === "matricula_confirmada" ||
    Boolean(payConfirmedAtRaw && payConfirmedAtRaw !== "null");
  const recurringGroupAssigned = Boolean(recurringGroupPairId && recurringGroupStatus !== "removed");
  const recurringManualConfigStarted = hasLeadRecurringManualConfigSignal(lead);

  // GATE ESTRITO. Só entra na view nova de recorrente se:
  //   (a) usuario realmente passou pelo registro inicial do link
  //       (step >= 1 OU senha recorrente salva)
  //   OU
  //   (b) pagamento/matricula ja foi confirmada de qualquer forma
  //       (neste caso, independente de step/senha, devemos mostrar
  //       pelo menos 'Matricula concluída' na view nova).
  const recurringTrulyStarted =
    hasStep || hasPass || payConfirmedGlobal || recurringGroupAssigned || recurringManualConfigStarted;

  if (!recurringTrulyStarted) {
    // =============================
    // FASE EXPERIMENTAL PURA.
    // AINDA NÃO MEXEU NO LINK DE MATRICULA.
    // MANTER COMPORTAMENTO ANTIGO: só avisos basicos + experimental
    // (não forçar etapas recorrentes que o user não iniciou)
    // =============================
    const stateRaw = String((lead as any)?.state ?? "").trim();
    const cityRaw = String((lead as any)?.city ?? "").trim();
    if (!stateRaw && !cityRaw) {
      return { title: "Falta estado e cidade", body: "Clique em Editar no card Informações para preencher.", tone: "warning" };
    }
    if (stateRaw && !cityRaw) {
      return { title: "Falta cidade", body: "Clique em Editar no card Informações para preencher.", tone: "warning" };
    }
    if (!stateRaw && cityRaw) {
      return { title: "Falta estado", body: "Clique em Editar no card Informações para preencher o estado.", tone: "warning" };
    }
    const recurringWeekdayOkOld = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"].includes(String(wdRaw.toLowerCase()));
    const recurringTimeOkOld = Boolean(String((lead as any)?.recurring_class_professor_time ?? "").trim()) || Boolean(String((lead as any)?.recurring_class_lead_time ?? "").trim());
    const regStepOld = stepRaw;
    const regStepOkOld = Number.isFinite(regStepOld) && regStepOld >= 1 && regStepOld <= 12;
    const recurringProfessorOkOld =
      Boolean(String((lead as any)?.recurring_class_professor_name ?? "").trim()) ||
      Boolean(String((lead as any)?.recurring_class_professor_phone ?? "").trim());
    const recOld = recurringWeekdayOkOld || recurringTimeOkOld || regStepOkOld || recurringProfessorOkOld;
    if (recOld && !recurringWeekdayOkOld && !recurringTimeOkOld) {
      return { title: "Falta dia e horário recorrentes", body: "Defina dia e horário para continuar.", tone: "warning" };
    }
    if (recOld && recurringWeekdayOkOld && !recurringTimeOkOld) {
      return { title: "Falta horário recorrente", body: "Defina o horário da aula recorrente.", tone: "warning" };
    }
    if (recOld && !recurringWeekdayOkOld && recurringTimeOkOld) {
      return { title: "Falta dia recorrente", body: "Defina o dia da semana da aula recorrente.", tone: "warning" };
    }
    const expMeta = buildExperimentalMetaForList(lead);
    if (!recOld && expMeta.tone === "warning") {
      return { title: expMeta.label, body: "Complete os dados para agendar a aula experimental.", tone: "warning" };
    }
    return null;
  }

  // ============================================================
  // A PARTIR DAQUI: RECORRENTE REALMENTE INICIADO OU PAGAMENTO
  // CONFIRMADO. RODAR A NOVA SEQUENCIA ESTRITA OBRIGATORIA.
  // ============================================================

  // ===== PASSO 0: LOCALIZACAO (Estado + Cidade) =====
  const stateRaw = String((lead as any)?.state ?? "").trim();
  const cityRaw = String((lead as any)?.city ?? "").trim();
  const locationOk = Boolean(stateRaw) && Boolean(cityRaw);

  if (!locationOk) {
    if (!stateRaw && !cityRaw) {
      return { title: "Falta Estado e Cidade", body: "O aluno ainda não preencheu a etapa de localização no link de matrícula.", tone: "info" };
    }
    if (stateRaw && !cityRaw) {
      return { title: "Falta Cidade", body: "O estado foi preenchido mas ainda falta a cidade no link de matrícula.", tone: "info" };
    }
    return { title: "Falta Estado", body: "A cidade foi preenchida mas ainda falta o estado no link de matrícula.", tone: "info" };
  }

  // ===== PASSO 1: DIA E HORARIO RECORRENTE =====
  const recurringWeekdayOk = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"].includes(String((lead as any)?.recurring_class_weekday ?? "").trim().toLowerCase());
  const professorTimeRaw = String((lead as any)?.recurring_class_professor_time ?? "").trim();
  const leadTimeRaw = String((lead as any)?.recurring_class_lead_time ?? "").trim();
  const recurringTimeOk = Boolean(professorTimeRaw) || Boolean(leadTimeRaw);
  const scheduleOk = recurringWeekdayOk && recurringTimeOk;

  if (!scheduleOk) {
    if (recurringWeekdayOk && !recurringTimeOk) {
      return { title: "Falta horário recorrente", body: "Horário da aula ainda não foi escolhido no link de matrícula.", tone: "info" };
    }
    if (!recurringWeekdayOk && recurringTimeOk) {
      return { title: "Falta dia da semana recorrente", body: "Horário definido, mas dia da semana ainda não foi escolhido no link de matrícula.", tone: "info" };
    }
    return { title: "Falta Dia e Horário Recorrentes", body: "Aulas recorrentes ainda não definidas.", tone: "info" };
  }

  // ===== PASSO 2: CONTRATO =====
  const contractStatusRaw = String((lead as any)?.contract_status ?? "").trim().toLowerCase();
  const contractSignedAtRaw = String((lead as any)?.contract_signed_at ?? "").trim();
  const contractPdfRaw = String((lead as any)?.contract_pdf_url ?? "").trim();
  const contractAceito =
    contractStatusRaw === "aceito" ||
    contractStatusRaw === "assinado" ||
    contractStatusRaw === "concluido" ||
    contractStatusRaw === "confirmado" ||
    Boolean(contractSignedAtRaw && contractSignedAtRaw !== "null") ||
    Boolean(contractPdfRaw && contractPdfRaw !== "null");

  if (!contractAceito) {
    return { title: "Falta aceitar contrato", body: "O aluno deve aceitar os termos do contrato agora.", tone: "info" };
  }

  // ===== PASSO 3: PAGAMENTO =====
  const payConfirmed = payConfirmedGlobal;

  if (!payConfirmed) {
    return { title: "Falta confirmar pagamento", body: "Confirme o pagamento para liberar o painel do aluno.", tone: "info" };
  }

  // ===== PASSO 4: CONCLUIDA =====
  return { title: "Matrícula concluída", body: "Todos os dados foram confirmados.", tone: "success" };
}

function buildRecurringClassUrl(lead: AtendimentoLeadListItem): string {
  const nomeStr = String(lead.full_name ?? "").trim();
  const telStr = String(lead.phone ?? "").replace(/\D/g, "").trim();
  const baseOrigin = typeof window !== "undefined" && window?.location?.origin ? String(window.location.origin) : "";
  const qs = new URLSearchParams();
  if (nomeStr) qs.set("nome", nomeStr);
  if (telStr) qs.set("telefone", telStr);
  const rel = `/cadastro/recorrente?${qs.toString()}`;
  if (baseOrigin) return new URL(rel, baseOrigin).toString();
  return rel;
}

const STUDENT_DASHBOARD_DEFAULT_URL = (() => {
  try {
    const v = String(EXPERIMENTAL_CLASS_DEFAULT_STUDENT_DASHBOARD_LINK ?? "").trim();
    if (v) return v;
  } catch {}
  return "https://www.autobot.business/cadastro/recorrente";
})();

function buildStudentDashboardUrl(lead: AtendimentoLeadListItem): string {
  const phoneDigits = String(lead.phone ?? "").replace(/\D/g, "").trim();
  const leadFullName = String(lead.full_name ?? "").trim();
  const firstName = (() => {
    const parts = leadFullName.split(/\s+/).filter(Boolean);
    if (!parts.length) return "";
    return parts[0];
  })();
  const base = STUDENT_DASHBOARD_DEFAULT_URL;
  const qs = new URLSearchParams();
  if (firstName) qs.set("nome", firstName);
  if (phoneDigits.length >= 10) qs.set("telefone", phoneDigits);
  if (String(lead.id ?? "").trim()) qs.set("id", String(lead.id).trim());
  const qsStr = qs.toString();
  if (!qsStr) return base;
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}${qsStr}`;
}

function isLeadMatriculaConcluida(lead: AtendimentoLeadListItem): boolean {
  const recurringGroupPairId = String((lead as any)?.recurring_class_group_pair_id ?? "").trim();
  const recurringGroupStatus = String((lead as any)?.recurring_class_group_status ?? "")
    .trim()
    .toLowerCase();
  const payStatusRaw = String((lead as any)?.payment_status ?? "").trim().toLowerCase();
  const payConfirmedAtRaw = String((lead as any)?.payment_confirmed_at ?? "").trim();
  const leadStatusRaw = String((lead as any)?.status ?? "").trim().toLowerCase();
  const funnelRaw = String((lead as any)?.funnel_stage ?? "").trim().toLowerCase();
  const autoConvertedByRecurringGroup =
    Boolean(recurringGroupPairId) &&
    recurringGroupStatus === "assigned" &&
    (leadStatusRaw === "aluno" || funnelRaw === "aluno_recorrente_cadastrado");
  return (
    payStatusRaw === "confirmado" ||
    payStatusRaw === "matriculado" ||
    Boolean(payConfirmedAtRaw && payConfirmedAtRaw !== "null") ||
    leadStatusRaw === "matriculado" ||
    leadStatusRaw === "matricula_confirmada" ||
    funnelRaw === "matriculado" ||
    funnelRaw === "matricula_confirmada" ||
    autoConvertedByRecurringGroup
  );
}

export function AtendimentoClient() {
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const router = useRouter();
  const searchParams = useSearchParams();

  // Retorna TRUE se houver QUALQUER filtro ativo (qualquer tipo).
  // Quando === FALSE (tudo vazio), a URL deve ser a base /app/atendimento (sem query params).
  // Usado pelos handlers de Limpar e Aplicar do filtro avançado e do onChange do calendário.
  const hasAnyFilterActive = useCallback((f: LeadFilters): boolean => {
    if (f.createdFrom || f.createdTo) return true;
    if (
      f.bookingDateFrom ||
      f.bookingDateTo ||
      f.bookingProfessorName ||
      f.bookingPhone ||
      f.bookingPN ||
      Array.isArray(f.bookingLeadIds) && f.bookingLeadIds.length > 0
    ) {
      return true;
    }
    for (const k of ADVANCED_FILTER_KEYS) {
      const v = (f as any)[k];
      if (Array.isArray(v) && v.length > 0) return true;
      if (typeof v === "boolean" && v === true) return true;
    }
    return false;
  }, []);
  const [summary, setSummary] = useState<AtendimentoSummary>(EMPTY_SUMMARY);
  const [panelLeads, setPanelLeads] = useState<AtendimentoLeadListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [activeTab, setActiveTab] = useState<LeadDetailsTab>("visao_geral");
  const tabsScrollDesktopRef = useRef<HTMLDivElement | null>(null);
  const tabsScrollMobileRef = useRef<HTMLDivElement | null>(null);
  const postAttendanceSendLocksRef = useRef<Map<string, number>>(new Map());
  const [desktopTabsCanLeft, setDesktopTabsCanLeft] = useState(false);
  const [desktopTabsCanRight, setDesktopTabsCanRight] = useState(false);
  const [mobileTabsCanLeft, setMobileTabsCanLeft] = useState(false);
  const [mobileTabsCanRight, setMobileTabsCanRight] = useState(false);
  const [createLeadOpen, setCreateLeadOpen] = useState(false);
  const [createLeadPhone, setCreateLeadPhone] = useState("");
  const [createLeadName, setCreateLeadName] = useState("");
  const [createLeadSaving, setCreateLeadSaving] = useState(false);
  const [observacoesDraft, setObservacoesDraft] = useState<string>("");
  const [observacoesSaving, setObservacoesSaving] = useState(false);
  const [showMobileLeadModal, setShowMobileLeadModal] = useState(false);
  const [showMetricsModal, setShowMetricsModal] = useState(false);
  const [showFiltersModal, setShowFiltersModal] = useState(false);
  const [showColorLegendModal, setShowColorLegendModal] = useState(false);
  const [isMobileViewport, setIsMobileViewport] = useState(false);
  const [botExperimentalDisabled, setBotExperimentalDisabled] = useState<boolean>(false);
  const [botExperimentalLoading, setBotExperimentalLoading] = useState<boolean>(false);
  const [experimentalGroupSettings, setExperimentalGroupSettings] =
    useState<ExperimentalGroupSettingsPayload | null>(null);
  const [experimentalGroupWeekdayOptions, setExperimentalGroupWeekdayOptions] = useState<
    Array<{ value: string; label: string }>
  >([]);
  const [experimentalGroupSettingsOpen, setExperimentalGroupSettingsOpen] = useState(false);
  const [experimentalGroupSettingsLoading, setExperimentalGroupSettingsLoading] = useState(false);
  const [experimentalGroupSettingsSaving, setExperimentalGroupSettingsSaving] = useState(false);
  const [experimentalGroupTogglingPairId, setExperimentalGroupTogglingPairId] = useState("");
  const [experimentalGroupCreateTypeModalOpen, setExperimentalGroupCreateTypeModalOpen] =
    useState(false);
  const [experimentalGroupCreatePairNumber, setExperimentalGroupCreatePairNumber] = useState<
    number | null
  >(null);
  const experimentalGroupSettingsLastSavedSnapshotRef = useRef<string>("");
  const [experimentalGroupAvailability, setExperimentalGroupAvailability] =
    useState<ExperimentalAvailabilityPayload | null>(null);
  const [experimentalGroupAvailabilityByProfessor, setExperimentalGroupAvailabilityByProfessor] =
    useState<ExperimentalAvailabilityByProfessorPayload>({});
  const [experimentalGroupPairUsage, setExperimentalGroupPairUsage] =
    useState<ExperimentalGroupPairUsagePayload>({});
  const [experimentalGroupPairActivity, setExperimentalGroupPairActivity] =
    useState<ExperimentalGroupPairActivityPayload>({});
  const [experimentalGroupFormSlots, setExperimentalGroupFormSlots] = useState<
    ExperimentalGroupFormSlot[]
  >(createDefaultExperimentalGroupFormSlots);
  const [experimentalGroupFormDateIdsByPairId, setExperimentalGroupFormDateIdsByPairId] = useState<
    Record<string, string>
  >({});
  const [editLeadOpen, setEditLeadOpen] = useState(false);
  const [editLeadName, setEditLeadName] = useState("");
  const [editLeadPhone, setEditLeadPhone] = useState("");
  const [editLeadCity, setEditLeadCity] = useState("");
  const [editLeadState, setEditLeadState] = useState("");
  const [editLeadCountry, setEditLeadCountry] = useState("");
  const [editLeadTimezone, setEditLeadTimezone] = useState("");
  const [editLeadSaving, setEditLeadSaving] = useState(false);

  const [editLocationOpen, setEditLocationOpen] = useState(false);
  const [editLocationCity, setEditLocationCity] = useState("");
  const [editLocationState, setEditLocationState] = useState("");
  const [editLocationSaving, setEditLocationSaving] = useState(false);

  const [isEditExperimentalOpen, setIsEditExperimentalOpen] = useState(false);
  const [editingExperimentalLead, setEditingExperimentalLead] = useState<AtendimentoLeadListItem | null>(null);
  const [experimentalBookingModalContext, setExperimentalBookingModalContext] = useState<"experimental" | "recurring">("experimental");
  const [savingExperimentalLeadId, setSavingExperimentalLeadId] = useState<string | null>(null);
  const [loadingExperimentalAvailability, setLoadingExperimentalAvailability] = useState<boolean>(false);
  const [experimentalAvailability, setExperimentalAvailability] = useState<{
    dates: any[];
    slotsByDate: Record<string, any[]>;
    lead_timezone: string;
  } | null>(null);
  const [selectedExperimentalDateId, setSelectedExperimentalDateId] = useState<string | null>(null);
  const [selectedExperimentalSlotId, setSelectedExperimentalSlotId] = useState<string | null>(null);

  const [isExpInfoOpen, setIsExpInfoOpen] = useState(false);
  const [expInfoLead, setExpInfoLead] = useState<AtendimentoLeadListItem | null>(null);
  const [isExperimentalGroupModalOpen, setIsExperimentalGroupModalOpen] = useState(false);
  const [experimentalGroupLead, setExperimentalGroupLead] =
    useState<AtendimentoLeadListItem | null>(null);
  const [experimentalGroupLoading, setExperimentalGroupLoading] = useState(false);
  const [experimentalGroupActionLoading, setExperimentalGroupActionLoading] = useState(false);
  const [experimentalGroupSlots, setExperimentalGroupSlots] = useState<
    ExperimentalGroupSlotPayload[]
  >([]);
  const [experimentalGroupCanOpenModal, setExperimentalGroupCanOpenModal] = useState(false);
  const [experimentalGroupLeadSlotType, setExperimentalGroupLeadSlotType] = useState<
    "experimental" | "recorrente" | null
  >(null);
  const [experimentalGroupSettingsAssignProfPairId, setExperimentalGroupSettingsAssignProfPairId] =
    useState("");
  const [experimentalGroupActionMenuPairId, setExperimentalGroupActionMenuPairId] = useState("");
  const [experimentalGroupCompletingPairId, setExperimentalGroupCompletingPairId] = useState("");
  const [experimentalGroupConfirmingPairId, setExperimentalGroupConfirmingPairId] = useState("");
  const [experimentalGroupSendingNotificationPairId, setExperimentalGroupSendingNotificationPairId] =
    useState("");
  const [experimentalGroupLessonLinkDraftByPairId, setExperimentalGroupLessonLinkDraftByPairId] =
    useState<Record<string, string>>({});
  const [experimentalGroupLessonLinkSavingPairId, setExperimentalGroupLessonLinkSavingPairId] =
    useState("");
  const experimentalGroupAutoConfirmLockRef = useRef<Map<string, string>>(new Map());
  const [experimentalGroupSelectedDateId, setExperimentalGroupSelectedDateId] = useState<
    string | null
  >(null);
  const [experimentalGroupSelectedPairId, setExperimentalGroupSelectedPairId] = useState<
    string | null
  >(null);
  const [experimentalGroupSelectedSlotId, setExperimentalGroupSelectedSlotId] = useState<
    string | null
  >(null);
  const [isRecurringInfoOpen, setIsRecurringInfoOpen] = useState(false);
  const [recurringInfoLead, setRecurringInfoLead] = useState<AtendimentoLeadListItem | null>(null);

  const [isEditSenhaOpen, setIsEditSenhaOpen] = useState(false);
  const [editSenhaValue, setEditSenhaValue] = useState("");
  const [editSenhaSaving, setEditSenhaSaving] = useState(false);

  const LIST_PAGE_SIZE = 20;
  const [leadListPage, setLeadListPage] = useState(1);
  // ==================== FORÇADOR DE QUICK FILTER POR URL ====================
  // User confirmou: "funcionava em filtros avançados" e "muda a url, faz alguma coisa".
  // Motivo: SEMPRE que o usuário clicar no GraduationCap, atualizamos a URL.
  // O applyFiltersToLeads agora LER SEMPRE a URL atual (window.location.search)
  // independentemente do que chegar no objeto f — assim se f.quickStatusList for
  // apagado por qualquer reset/Spread acidental, o quick ainda funciona.
  // Além disso, mantemos state `quickUrlForceTick` como dependência extra do
  // useMemo de filteredLeads para garantir re-execução.
  const [quickUrlForceTick, setQuickUrlForceTick] = useState(0);
  const bumpQuickUrlForceTick = useCallback(() => {
    setQuickUrlForceTick((x) => x + 1);
  }, []);
  useEffect(() => {
    if (typeof window === "undefined") return;
    bumpQuickUrlForceTick();
    const handler = () => bumpQuickUrlForceTick();
    window.addEventListener("popstate", handler);
    return () => window.removeEventListener("popstate", handler);
  }, [bumpQuickUrlForceTick]);
  // Leitor de quick SEMPRE VIVO (direto de window.location.search — independe de searchParams e f):
  const currentUrlQuickIdsDirect = (): string[] => {
    const out: string[] = [];
    if (typeof window === "undefined") return out;
    try {
      const qs = new URLSearchParams(window.location.search);
      const raw = qs.get("quickStatusList") ?? qs.get("quick") ?? qs.get("qs") ?? "";
      if (!raw) return out;
      const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
      for (const p of parts) {
        if (!p) continue;
        if (p.startsWith("quick__")) out.push(p);
        else out.push(`quick__${p}`);
      }
    } catch {}
    return Array.from(new Set(out));
  };
  // =========================================================================

  // Campos 100% CONTROLADOS PELO MODAL DE FILTROS AVANÇADOS.
  // Estes são os ÚNICOS campos que o modal de filtros avançados tem permissão de
  // ler/escrever. Os campos de calendário (createdFrom/createdTo) e de filtro de
  // aula (booking*) são COMPARTILHADOS com outros componentes e NUNCA devem ser
  // tocados pelo filtro avançado — garante independência TOTAL entre eles.
  const ADVANCED_FILTER_KEYS = [
    "quickStatusList",
    "statusList",
    "stageList",
    "countries",
    "states",
    "onlyWithUnread",
    "onlyWithPhone",
    "onlyWithEmail",
    "onlyWithScheduledClass",
    "onlyWithContract",
  ] as const;
  type AdvancedFilterKey = (typeof ADVANCED_FILTER_KEYS)[number];

  type LeadFilters = {
    quickStatusList?: string[];
    statusList: string[];
    stageList: string[];
    countries: string[];
    states: string[];
    onlyWithUnread: boolean;
    onlyWithPhone: boolean;
    onlyWithEmail: boolean;
    onlyWithScheduledClass: boolean;
    onlyWithContract: boolean;
    createdFrom: string;
    createdTo: string;
    // Filtro NOVO (botão Ver do modal programação-do-dia):
    // mostra SÓ os leads cuja AULA EXPERIMENTAL aconteceu no dia escolhido (professor_date do booking)
    // e professor escolhido (qualquer match nome/telefone). Exatamente a lista do modal.
    bookingDateFrom: string;
    bookingDateTo: string;
    bookingProfessorName: string;
    bookingPhone?: string;
    bookingPN?: boolean;
    bookingLeadIds?: string[];
    bookingPhoneDigits?: string;
  };
  const EMPTY_FILTERS: LeadFilters = {
    quickStatusList: [],
    statusList: [],
    stageList: [],
    countries: [],
    states: [],
    onlyWithUnread: false,
    onlyWithPhone: false,
    onlyWithEmail: false,
    onlyWithScheduledClass: false,
    onlyWithContract: false,
    createdFrom: "",
    createdTo: "",
    bookingDateFrom: "",
    bookingDateTo: "",
    bookingProfessorName: "",
    bookingPhone: "",
    bookingPN: false,
    bookingLeadIds: [],
    bookingPhoneDigits: "",
  };
  // EMPTY_ADVANCED_FILTERS: objeto com SÓ os 9+1 campos do filtro avançado, todos vazios.
  // Usado para iniciar um draft novo SEM herdar valores do calendário (createdFrom/createdTo etc).
  const EMPTY_ADVANCED_FILTERS: Pick<LeadFilters, AdvancedFilterKey> = {
    quickStatusList: [],
    statusList: [],
    stageList: [],
    countries: [],
    states: [],
    onlyWithUnread: false,
    onlyWithPhone: false,
    onlyWithEmail: false,
    onlyWithScheduledClass: false,
    onlyWithContract: false,
  };

  // Extrai de um filters SÓ os 9 campos do filtro avançado (ignora resto).
  const pickAdvancedOnly = (f: LeadFilters): Pick<LeadFilters, AdvancedFilterKey> => {
    const out = { ...EMPTY_ADVANCED_FILTERS };
    for (const k of ADVANCED_FILTER_KEYS) out[k] = (f as any)[k] ?? EMPTY_ADVANCED_FILTERS[k];
    return out;
  };
  // Mescla apenas os 9 campos avançados do draft em activeFilters — PRESERVA intactos
  // createdFrom/createdTo (calendário de cadastro) e booking* (botão Ver, limpo separadamente).
  const mergeAdvancedOnly = (active: LeadFilters, advancedDraft: Pick<LeadFilters, AdvancedFilterKey>): LeadFilters => {
    const next: any = { ...active };
    for (const k of ADVANCED_FILTER_KEYS) next[k] = (advancedDraft as any)[k];
    return next;
  };
  const [activeFilters, setActiveFilters] = useState<LeadFilters>(EMPTY_FILTERS);
  const [draftFilters, setDraftFilters] = useState<LeadFilters>(EMPTY_FILTERS);
  const fallbackRefreshIntervalRef = useRef<number | null>(null);
  const realtimeSubscribedRef = useRef(false);
  const initialLoadCompletedRef = useRef(false);
  const suppressAutoSelectUntilRef = useRef<number>(0);
  const explicitSelectLockRef = useRef<boolean>(false);
  // Lock para PROTEGER o setLeadListPage() do handleDeleteSelected de ser
  // ZERADO (para 1) pelo useEffect() L2002 que roda ao panelLeads.length mudar.
  // Sempre que excluirmos um registro, setamos o safePageAfter manualmente e
  // travamos esse lock por ~50ms → o useEffect pula o reset. Depois expira e
  // tudo volta ao normal (reset page=1 ao mudar filtro/busca continua OK).
  const preventResetPageUntilRef = useRef<number>(0);

  // Detecta viewport <1201px (tamanho MOBILE para layout atendimento)
  useEffect(() => {
    function updateViewport() {
      if (typeof window === "undefined") return;
      setIsMobileViewport(window.innerWidth < 1201);
    }
    updateViewport();
    window.addEventListener("resize", updateViewport);
    return () => window.removeEventListener("resize", updateViewport);
  }, []);

  // HIDRATA FILTROS INICIAIS a partir dos query params (botão "Ver" do modal programação-do-dia):
  //   ?stage=aula_experimental_agendada&bookingProfessor=Nathan+Camargo&bookingFrom=YYYY-MM-DD&bookingTo=YYYY-MM-DD
  // Roda UMA VEZ no mount (initialUrlFiltersAppliedRef), nunca mais depois.
  const initialUrlFiltersAppliedRef = useRef<boolean>(false);
  useEffect(() => {
    if (initialUrlFiltersAppliedRef.current) return;
    try {
      const stageQ = String(searchParams?.get("stage") ?? searchParams?.get("stageList") ?? "").trim();
      const statusQ = String(searchParams?.get("status") ?? searchParams?.get("statusList") ?? "").trim();
      const qQ = String(searchParams?.get("q") ?? searchParams?.get("query") ?? searchParams?.get("search") ?? "").trim();
      const fromQ = String(searchParams?.get("from") ?? searchParams?.get("createdFrom") ?? "").trim().slice(0, 10);
      const toQ = String(searchParams?.get("to") ?? searchParams?.get("createdTo") ?? "").trim().slice(0, 10);
      // NOVOS params do botão Ver (filtrar POR AULA do dia/professor, não por data de cadastro):
      const bookingFromQ = String(searchParams?.get("bookingFrom") ?? searchParams?.get("bookingDate") ?? "").trim().slice(0, 10);
      const bookingToQ = String(searchParams?.get("bookingTo") ?? searchParams?.get("bookingDate") ?? "").trim().slice(0, 10);
      const bookingProfQ = String(searchParams?.get("bookingProfessor") ?? searchParams?.get("teacher") ?? searchParams?.get("prof") ?? "").trim();
      const bookingPhoneQ = String(searchParams?.get("bookingPhone") ?? searchParams?.get("phone") ?? "").trim();
      const bookingPNQ = String(searchParams?.get("bookingPN") ?? "").trim().toLowerCase() === "1";
      // ===== NOVO PARAM EXATO (conjunto explícito do botão Ver do modal programação) =====
      // Evita bugs de falsos positivos/negativos do includesProf client-side:
      //   - Aline Faustino (LB) aparecendo no Ver de "Professor não atribuído" (23/09);
      //   - José Marcos (composite PN) não aparecendo no Ver do PN (26/09, colunas físicas não tem booking composite);
      //   - Marcela (PN rec) aparecendo no Ver de NC (26/09).
      const bookingLeadIdsRaw = String(searchParams?.get("bookingLeadIds") ?? searchParams?.get("leadIds") ?? searchParams?.get("ids") ?? "").trim();
      const bookingLeadIdsQ: string[] = bookingLeadIdsRaw
        ? Array.from(new Set(bookingLeadIdsRaw.split(",").map((s) => s.trim()).filter(Boolean)))
        : [];
      // Quick filter por URL (bypass: ?quickStatusList=quick__matriculado ou ?quick=matriculado)
      const quickRaw = String(searchParams?.get("quickStatusList") ?? searchParams?.get("quick") ?? searchParams?.get("qs") ?? "").trim();
      const quickStatusListQ: string[] = quickRaw
        ? Array.from(
            new Set(
              quickRaw
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean)
                .map((p) => (p.startsWith("quick__") ? p : `quick__${p}`)),
            ),
          )
        : [];
      const nextActive = { ...EMPTY_FILTERS };
      const nextDraft = { ...EMPTY_FILTERS };
      let changed = false;
      if (quickStatusListQ.length > 0) {
        nextActive.quickStatusList = quickStatusListQ;
        nextDraft.quickStatusList = quickStatusListQ;
        changed = true;
      }
      if (stageQ) {
        const candidates = stageQ.split(",").map((s) => s.trim()).filter(Boolean);
        if (candidates.length) {
          nextActive.stageList = candidates;
          nextDraft.stageList = candidates;
          changed = true;
        }
      }
      if (statusQ) {
        const candidates = statusQ.split(",").map((s) => s.trim()).filter(Boolean);
        if (candidates.length) {
          nextActive.statusList = candidates;
          nextDraft.statusList = candidates;
          changed = true;
        }
      }
      if (/^\d{4}-\d{2}-\d{2}$/.test(fromQ)) {
        nextActive.createdFrom = fromQ;
        nextDraft.createdFrom = fromQ;
        changed = true;
      }
      if (/^\d{4}-\d{2}-\d{2}$/.test(toQ)) {
        nextActive.createdTo = toQ;
        nextDraft.createdTo = toQ;
        changed = true;
      }
      // NOVO: filtro de aula (experimental OU recorrente) do dia + professor (exatamente os bookings do modal)
      const hasBookingFilter =
        /^\d{4}-\d{2}-\d{2}$/.test(bookingFromQ) ||
        /^\d{4}-\d{2}-\d{2}$/.test(bookingToQ) ||
        Boolean(bookingProfQ) ||
        Boolean(bookingPhoneQ) ||
        Boolean(bookingPNQ) ||
        Boolean(bookingLeadIdsQ.length);
      if (hasBookingFilter) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(bookingFromQ)) nextActive.bookingDateFrom = bookingFromQ;
        if (/^\d{4}-\d{2}-\d{2}$/.test(bookingToQ)) nextActive.bookingDateTo = bookingToQ;
        if (bookingProfQ) nextActive.bookingProfessorName = bookingProfQ;
        if (bookingPNQ) nextActive.bookingProfessorName = "Professor não atribuído";
        nextDraft.bookingDateFrom = nextActive.bookingDateFrom;
        nextDraft.bookingDateTo = nextActive.bookingDateTo;
        nextDraft.bookingProfessorName = nextActive.bookingProfessorName;
        // Phone passa por casting pois não está no tipo principal (não exposto na UI, só via URL)
        (nextActive as any).bookingPhone = bookingPhoneQ;
        (nextDraft as any).bookingPhone = bookingPhoneQ;
        (nextActive as any).bookingPN = bookingPNQ;
        (nextDraft as any).bookingPN = bookingPNQ;
        // ===== bookingLeadIdsQ: array explícito de ids alvo MAIOR PRIORIDADE que includesProf client-side =====
        // Lista exata enviada pelo botão Ver do modal programação-do-dia (ocupadosList[].aluno.id).
        // 100% match com o que aparece no card, sem falsos positivos/negativos por colunas faltantes.
        (nextActive as any).bookingLeadIds = bookingLeadIdsQ;
        (nextDraft as any).bookingLeadIds = bookingLeadIdsQ;
        changed = true;
        // ⚠️ ATENÇÃO: NÃO setar stageList=["aula_experimental_agendada"] automaticamente aqui.
        // No mesmo dia/professor pode ter EXPERIMENTAIS (agendados) E RECORRENTES (Aluno).
        // O filtro de bookingDateFrom/To + professor name/phone já é restritivo o suficiente para
        // retornar exatamente os leads das aulas que aparecem NO MODAL "Programação do dia".
        // Setar stage hardcoded causava o bug "Aparece X aulas no modal mas Ver leva pra 0 registros"
        // quando alguma aula era RECORRENTE (Aluno).
      }
      if (changed) {
        setActiveFilters(nextActive);
        setDraftFilters(nextDraft);
      }
      if (qQ && !hasBookingFilter) {
        // Q search só mantemos se NÃO temos booking filter (booking filter já garante o conjunto certo,
        // o search q=NomeProfessor estava bagunçando e mostrando "nenhum registro ainda")
        setSearchQuery(qQ);
      }
    } catch {}
    initialUrlFiltersAppliedRef.current = true;
  }, [searchParams]);

  // Quando troca pra desktop, fecha modal (nao precisa mais, section esta visivel!)
  useEffect(() => {
    if (!isMobileViewport) setShowMobileLeadModal(false);
  }, [isMobileViewport]);

  const selectedLead = useMemo<AtendimentoLeadListItem | null>(() => {
    if (!selectedLeadId) return null;
    return panelLeads.find((l) => l.id === selectedLeadId) ?? null;
  }, [panelLeads, selectedLeadId]);

  const selectedExperimentalGroupSlot = useMemo<ExperimentalGroupSlotPayload | null>(() => {
    if (!experimentalGroupSelectedSlotId) return null;
    return (
      experimentalGroupSlots.find((slot) => String(slot.id) === experimentalGroupSelectedSlotId) ??
      null
    );
  }, [experimentalGroupSelectedSlotId, experimentalGroupSlots]);

  const experimentalGroupVisibleSlots = useMemo<ExperimentalGroupSlotPayload[]>(() => {
    return experimentalGroupSlots.filter(
      (slot) => slot.available_seats > 0 || slot.is_current_lead_assigned,
    );
  }, [experimentalGroupSlots]);

  const experimentalGroupTurmaOptions = useMemo<
    Array<{
      pairId: string;
      turmaNumber: number;
      pairName: string | null;
      professorName: string | null;
      professorPhone: string | null;
      previewDate: string | null;
      previewTime: string | null;
      occupiedSeats: number;
      capacity: number;
      availableSeats: number;
      hasCurrentLeadAssigned: boolean;
      slotCount: number;
    }>
  >(() => {
    const grouped = new Map<
      string,
      {
        pairId: string;
        pairName: string | null;
        professorName: string | null;
        professorPhone: string | null;
          previewDate: string | null;
          previewTime: string | null;
          previewStartAt: string | null;
        occupiedSeats: number;
        capacity: number;
        availableSeats: number;
        hasCurrentLeadAssigned: boolean;
        slotCount: number;
      }
    >();

    for (const slot of experimentalGroupVisibleSlots) {
      const pairId = String(slot.pair_id ?? "").trim();
      if (!pairId) continue;
      const current = grouped.get(pairId) ?? {
        pairId,
        pairName: String(slot.pair_name ?? "").trim() || null,
        professorName: slot.professor_name ?? null,
        professorPhone: slot.professor_phone ?? null,
          previewDate:
            String(slot.lead_date ?? "").trim() ||
            String(slot.professor_date ?? "").trim() ||
            null,
          previewTime:
            String(slot.lead_time ?? "").trim() ||
            String(slot.professor_time ?? "").trim() ||
            null,
          previewStartAt: String(slot.professor_start_at ?? "").trim() || null,
        occupiedSeats: slot.occupied_seats,
        capacity: slot.capacity,
        availableSeats: slot.available_seats,
        hasCurrentLeadAssigned: Boolean(slot.is_current_lead_assigned),
        slotCount: 0,
      };
      current.pairName = current.pairName ?? (String(slot.pair_name ?? "").trim() || null);
      current.professorName = current.professorName ?? slot.professor_name ?? null;
      current.professorPhone = current.professorPhone ?? slot.professor_phone ?? null;
      current.occupiedSeats = Math.max(current.occupiedSeats, Number(slot.occupied_seats ?? 0));
      current.capacity = Math.max(current.capacity, Number(slot.capacity ?? 0));
      current.availableSeats = Math.max(
        current.availableSeats,
        Number(slot.available_seats ?? 0),
      );
      const candidateStartAt = String(slot.professor_start_at ?? "").trim() || null;
      const shouldReplacePreview = Boolean(slot.is_current_lead_assigned)
        ? !current.hasCurrentLeadAssigned ||
          !current.previewStartAt ||
          Boolean(candidateStartAt && candidateStartAt < current.previewStartAt)
        : !current.hasCurrentLeadAssigned &&
          (!current.previewStartAt ||
            Boolean(candidateStartAt && candidateStartAt < current.previewStartAt));
      if (shouldReplacePreview) {
        current.previewDate =
          String(slot.lead_date ?? "").trim() ||
          String(slot.professor_date ?? "").trim() ||
          null;
        current.previewTime =
          String(slot.lead_time ?? "").trim() ||
          String(slot.professor_time ?? "").trim() ||
          null;
        current.previewStartAt = candidateStartAt;
      }
      current.hasCurrentLeadAssigned =
        current.hasCurrentLeadAssigned || Boolean(slot.is_current_lead_assigned);
      current.slotCount += 1;
      grouped.set(pairId, current);
    }

    return Array.from(grouped.values())
      .sort((left, right) => {
        const leftNumber = Number(String(left.pairId).match(/(\d+)/)?.[1] ?? Number.NaN);
        const rightNumber = Number(String(right.pairId).match(/(\d+)/)?.[1] ?? Number.NaN);
        if (
          Number.isFinite(leftNumber) &&
          Number.isFinite(rightNumber) &&
          leftNumber !== rightNumber
        ) {
          return leftNumber - rightNumber;
        }
        return left.pairId.localeCompare(right.pairId);
      })
      .map((entry, index) => ({
        pairId: entry.pairId,
        turmaNumber: index + 1,
        pairName: entry.pairName,
        professorName: entry.professorName,
        professorPhone: entry.professorPhone,
        previewDate: entry.previewDate,
        previewTime: entry.previewTime,
        occupiedSeats: entry.occupiedSeats,
        capacity: entry.capacity,
        availableSeats: entry.availableSeats,
        hasCurrentLeadAssigned: entry.hasCurrentLeadAssigned,
        slotCount: entry.slotCount,
      }));
  }, [experimentalGroupVisibleSlots]);

  useEffect(() => {
    setExperimentalGroupSettingsAssignProfPairId("");
  }, [experimentalGroupLead?.id, isExperimentalGroupModalOpen]);

  const experimentalGroupFormPairs = useMemo<
    Array<{
      pairId: string;
      pairNumber: number;
      experimentalIndex: number;
      recurringIndex: number;
      assignedCount: number;
      hasAssignedMembers: boolean;
      hasExperimentalMembers: boolean;
      members: Array<{
        id: string;
        lead_id: string;
        full_name: string | null;
        phone: string | null;
      }>;
      latestExperimentalClass: {
        group_class_id: string;
        status: string | null;
        professor_date: string | null;
        professor_time: string | null;
        professor_start_at: string;
        confirmed_at: string | null;
        attendance_status: string | null;
        attendance_checked_at: string | null;
        lesson_link: string | null;
        student_notification_sent_at: string | null;
      } | null;
      experimentalSlot: ExperimentalGroupFormSlot;
      recurringSlot: ExperimentalGroupFormSlot;
    }>
  >(() => {
    const pairMap = new Map<
      string,
      {
        pairId: string;
        experimentalIndex: number;
        recurringIndex: number;
        experimentalSlot: ExperimentalGroupFormSlot | null;
        recurringSlot: ExperimentalGroupFormSlot | null;
      }
    >();

    experimentalGroupFormSlots.forEach((slot, index) => {
      const pairId = String(slot.pairId ?? "").trim() || `pair-${Math.floor(index / 2) + 1}`;
      const current =
        pairMap.get(pairId) ?? {
          pairId,
          experimentalIndex: -1,
          recurringIndex: -1,
          experimentalSlot: null,
          recurringSlot: null,
        };
      if (slot.slotType === "experimental") {
        current.experimentalIndex = index;
        current.experimentalSlot = slot;
      } else {
        current.recurringIndex = index;
        current.recurringSlot = slot;
      }
      pairMap.set(pairId, current);
    });

    return Array.from(pairMap.values())
      .filter((pair) => pair.experimentalSlot && pair.recurringSlot)
      .sort((a, b) => {
        const aNumber = Number(String(a.pairId).match(/(\d+)/)?.[1] ?? Number.NaN);
        const bNumber = Number(String(b.pairId).match(/(\d+)/)?.[1] ?? Number.NaN);
        if (Number.isFinite(aNumber) && Number.isFinite(bNumber) && aNumber !== bNumber) {
          return aNumber - bNumber;
        }
        return a.pairId.localeCompare(b.pairId);
      })
      .map((pair, index) => ({
        pairId: pair.pairId,
        pairNumber: index + 1,
        experimentalIndex: pair.experimentalIndex,
        recurringIndex: pair.recurringIndex,
        assignedCount: Math.max(
          0,
          Number(experimentalGroupPairUsage[pair.pairId]?.assigned_count ?? 0),
        ),
        hasAssignedMembers: Boolean(
          experimentalGroupPairUsage[pair.pairId]?.has_assigned_members,
        ),
        hasExperimentalMembers: Boolean(
          experimentalGroupPairUsage[pair.pairId]?.has_experimental_members,
        ),
        members: Array.isArray(experimentalGroupPairUsage[pair.pairId]?.members)
          ? (experimentalGroupPairUsage[pair.pairId]?.members as Array<{
              id: string;
              lead_id: string;
              full_name: string | null;
              phone: string | null;
            }>)
          : [],
        latestExperimentalClass:
          experimentalGroupPairActivity[pair.pairId]?.latest_experimental_class
            ? {
                group_class_id: String(
                  experimentalGroupPairActivity[pair.pairId]?.latest_experimental_class?.group_class_id ?? "",
                ).trim(),
                status:
                  String(
                    experimentalGroupPairActivity[pair.pairId]?.latest_experimental_class?.status ?? "",
                  ).trim() || null,
                professor_date:
                  String(
                    experimentalGroupPairActivity[pair.pairId]?.latest_experimental_class?.professor_date ?? "",
                  ).trim() || null,
                professor_time:
                  String(
                    experimentalGroupPairActivity[pair.pairId]?.latest_experimental_class?.professor_time ?? "",
                  ).trim() || null,
                professor_start_at: String(
                  experimentalGroupPairActivity[pair.pairId]?.latest_experimental_class?.professor_start_at ?? "",
                ).trim(),
                confirmed_at:
                  String(
                    experimentalGroupPairActivity[pair.pairId]?.latest_experimental_class?.confirmed_at ?? "",
                  ).trim() || null,
                attendance_status:
                  String(
                    experimentalGroupPairActivity[pair.pairId]?.latest_experimental_class?.attendance_status ?? "",
                  ).trim() || null,
                attendance_checked_at:
                  String(
                    experimentalGroupPairActivity[pair.pairId]?.latest_experimental_class?.attendance_checked_at ?? "",
                  ).trim() || null,
                lesson_link:
                  String(
                    experimentalGroupPairActivity[pair.pairId]?.latest_experimental_class?.lesson_link ?? "",
                  ).trim() || null,
                student_notification_sent_at:
                  String(
                    experimentalGroupPairActivity[pair.pairId]?.latest_experimental_class?.student_notification_sent_at ?? "",
                  ).trim() || null,
              }
            : null,
        experimentalSlot: pair.experimentalSlot as ExperimentalGroupFormSlot,
        recurringSlot: pair.recurringSlot as ExperimentalGroupFormSlot,
      }));
  }, [experimentalGroupFormSlots, experimentalGroupPairActivity, experimentalGroupPairUsage]);

  const experimentalGroupSlotsForSelectedTurma = useMemo<ExperimentalGroupSlotPayload[]>(() => {
    if (!experimentalGroupSelectedPairId) return experimentalGroupVisibleSlots;
    return experimentalGroupVisibleSlots.filter(
      (slot) => String(slot.pair_id ?? "").trim() === experimentalGroupSelectedPairId,
    );
  }, [experimentalGroupSelectedPairId, experimentalGroupVisibleSlots]);

  const experimentalGroupDateOptions = useMemo<
    Array<{
      id: string;
      dayLabel: string;
      weekdayShort: string;
      slotCount: number;
    }>
  >(() => {
    const grouped = new Map<
      string,
      {
        id: string;
        dayLabel: string;
        weekdayShort: string;
        slotCount: number;
      }
    >();

    for (const slot of experimentalGroupSlotsForSelectedTurma) {
      const dateId =
        String(slot.lead_date ?? "").trim() || String(slot.professor_date ?? "").trim();
      if (!dateId) continue;

      const current = grouped.get(dateId);
      if (current) {
        current.slotCount += 1;
        continue;
      }

      let weekdayShort = "";
      let dayLabel = dateId;
      try {
        if (/^\d{4}-\d{2}-\d{2}$/.test(dateId)) {
          const date = new Date(`${dateId}T12:00:00Z`);
          weekdayShort = new Intl.DateTimeFormat("pt-BR", {
            weekday: "short",
            timeZone: "UTC",
          })
            .format(date)
            .replace(/\./g, "")
            .slice(0, 3)
            .toUpperCase();
          dayLabel = new Intl.DateTimeFormat("pt-BR", {
            day: "numeric",
            timeZone: "UTC",
          }).format(date);
        }
      } catch {}

      grouped.set(dateId, {
        id: dateId,
        dayLabel,
        weekdayShort: weekdayShort || "DIA",
        slotCount: 1,
      });
    }

    return Array.from(grouped.values()).sort((left, right) => left.id.localeCompare(right.id));
  }, [experimentalGroupSlotsForSelectedTurma]);

  const experimentalGroupSelectedDateSlots = useMemo<ExperimentalGroupSlotPayload[]>(() => {
    if (!experimentalGroupSelectedDateId) return [];
    return experimentalGroupSlotsForSelectedTurma.filter((slot) => {
      const dateId =
        String(slot.lead_date ?? "").trim() || String(slot.professor_date ?? "").trim();
      return dateId === experimentalGroupSelectedDateId;
    });
  }, [experimentalGroupSelectedDateId, experimentalGroupSlotsForSelectedTurma]);

  function resolveExperimentalGroupLessonLinkForSlot(
    slot: ExperimentalGroupSlotPayload | null | undefined,
    resolvedGroupClassId?: string | null,
  ) {
    const slotLessonLink = String(slot?.lesson_link ?? "").trim();
    if (slotLessonLink) return slotLessonLink;

    const pairId = String(slot?.pair_id ?? "").trim();
    if (!pairId) return "";

    const latestExperimentalClass =
      experimentalGroupPairActivity[pairId]?.latest_experimental_class ?? null;
    const latestLessonLink = String(latestExperimentalClass?.lesson_link ?? "").trim();
    if (!latestLessonLink) return "";

    const latestGroupClassId = String(latestExperimentalClass?.group_class_id ?? "").trim();
    const slotGroupClassId = String(slot?.group_class_id ?? "").trim();
    const effectiveGroupClassId = String(resolvedGroupClassId ?? "").trim();

    if (
      !latestGroupClassId ||
      latestGroupClassId === effectiveGroupClassId ||
      latestGroupClassId === slotGroupClassId ||
      (!effectiveGroupClassId && !slotGroupClassId)
    ) {
      return latestLessonLink;
    }

    return latestLessonLink;
  }

  const experimentalGroupDisplayProfessor = useMemo<{ name: string; phone: string } | null>(() => {
    const sourceSlots =
      selectedExperimentalGroupSlot
        ? [selectedExperimentalGroupSlot]
        : experimentalGroupSelectedDateSlots.length > 0
          ? experimentalGroupSelectedDateSlots
          : experimentalGroupSlotsForSelectedTurma;
    const uniqueProfessors = Array.from(
      new Map(
        sourceSlots
          .map((slot) => {
            const name = String(slot.professor_name ?? "").trim();
            const phone = String(slot.professor_phone ?? "").trim();
            if (!name && !phone) return null;
            return [`${phone}::${name}`, { name, phone }] as const;
          })
          .filter(Boolean) as Array<readonly [string, { name: string; phone: string }]>,
      ).values(),
    );
    if (uniqueProfessors.length === 1) return uniqueProfessors[0] ?? null;
    return null;
  }, [
    experimentalGroupSelectedDateSlots,
    experimentalGroupSlotsForSelectedTurma,
    selectedExperimentalGroupSlot,
  ]);

  useEffect(() => {
    if (!experimentalGroupTurmaOptions.length) {
      if (experimentalGroupSelectedPairId) {
        setExperimentalGroupSelectedPairId(null);
        setExperimentalGroupSelectedDateId(null);
        setExperimentalGroupSelectedSlotId(null);
      }
      return;
    }

    const selectedPairStillExists = experimentalGroupTurmaOptions.some(
      (turma) => turma.pairId === experimentalGroupSelectedPairId,
    );
    if (selectedPairStillExists) return;

    const fallbackTurma =
      experimentalGroupTurmaOptions.find((turma) => turma.hasCurrentLeadAssigned) ??
      experimentalGroupTurmaOptions[0] ??
      null;
    const fallbackPairId = String(fallbackTurma?.pairId ?? "").trim() || null;
    setExperimentalGroupSelectedPairId(fallbackPairId);
    setExperimentalGroupSelectedDateId(null);
    setExperimentalGroupSelectedSlotId(null);
  }, [experimentalGroupSelectedPairId, experimentalGroupTurmaOptions]);

  useEffect(() => {
    if (!experimentalGroupSelectedPairId) return;
    const pairSlots = experimentalGroupVisibleSlots.filter(
      (slot) => String(slot.pair_id ?? "").trim() === experimentalGroupSelectedPairId,
    );
    if (!pairSlots.length) return;
    const assignedSlot =
      resolveAssignedExperimentalGroupSlot({
        slots: pairSlots,
        lead: experimentalGroupLead,
        leadSlotType: experimentalGroupLeadSlotType,
      }) ?? null;
    const fallbackSlot = assignedSlot ?? pairSlots[0] ?? null;

    const selectedSlotStillValid = pairSlots.some(
      (slot) => String(slot.id) === String(experimentalGroupSelectedSlotId ?? ""),
    );
    if (!selectedSlotStillValid) {
      setExperimentalGroupSelectedSlotId(fallbackSlot ? String(fallbackSlot.id) : null);
    }

    const selectedDateStillValid = pairSlots.some((slot) => {
      const dateId =
        String(slot.lead_date ?? "").trim() || String(slot.professor_date ?? "").trim();
      return dateId === experimentalGroupSelectedDateId;
    });
    if (!selectedDateStillValid) {
      const fallbackDate =
        fallbackSlot?.lead_date ??
        fallbackSlot?.professor_date ??
        "";
      setExperimentalGroupSelectedDateId(String(fallbackDate ?? "").trim() || null);
    }
  }, [
    experimentalGroupLead,
    experimentalGroupLeadSlotType,
    experimentalGroupSelectedDateId,
    experimentalGroupSelectedPairId,
    experimentalGroupSelectedSlotId,
    experimentalGroupVisibleSlots,
  ]);

  const bookingLocationOk = useMemo<boolean>(() => {
    if (!selectedLead) return false;
    const stateRaw = String((selectedLead as any)?.state ?? "").trim();
    const cityRaw = String((selectedLead as any)?.city ?? "").trim();
    return Boolean(stateRaw) && Boolean(cityRaw);
  }, [selectedLead]);

  // Quando TRUE: interessado acessou link matricula, concluiu cadastro inicial e VIRou ALUNO recorrente
  // Nesse momento:
  //   1. CARD RECORRENTE PASSA A EXISTIR (antes ficava oculto para interessados/experimental)
  //   2. CARD EXPERIMENTAL some completamente (é substituido pelo recorrente)
  // Regra 100% igual ao SummaryCards::isLeadInAlunosSection — garantir consistencia visual
  const showRecurringCard = useMemo<boolean>(() => {
    const lead = selectedLead as any;
    if (!lead) return false;
    if (!hasLeadRecurringFlowActive(selectedLead)) return false;
    const st = String(lead.status ?? "").trim().toLowerCase();
    const fs = String(lead?.funnel_stage ?? "").trim().toLowerCase();
    const rcs = String(lead?.recurring_class_status ?? "").trim().toLowerCase();
    const ps = String(lead?.payment_status ?? "").trim().toLowerCase();
    return (
      st === "aluno" ||
      st === "matriculado" ||
      st === "cadastro_recorrente_pendente_plataforma" ||
      st === "contrato_coletando_dados" ||
      st === "contrato_aguardando_aceite" ||
      st === "contrato_assinado" ||
      st === "matricula_confirmada" ||
      st === "pagamento_pendente_confirmacao" ||
      st === "pagamento_nao_realizado" ||
      fs === "aluno_recorrente_cadastrado" ||
      fs === "cadastro_recorrente_pendente_plataforma" ||
      fs === "pagamento_pendente_confirmacao" ||
      fs === "pagamento_nao_realizado" ||
      rcs === "cadastro_plataforma_pendente" ||
      rcs === "confirmado" ||
      ps === "pendente_confirmacao" ||
      ps === "nao_realizado" ||
      ps === "confirmado"
    );
  }, [selectedLead]);

  // ---- Controladores do card "Aulas recorrentes" (aba Agendamentos) para quem REALMENTE passou do cadastro inicial ----
  const [recAssignProfDropdownOpen, setRecAssignProfDropdownOpen] = useState<boolean>(false);
  const [recAssigningProfessor, setRecAssigningProfessor] = useState<boolean>(false);
  const [recSendingNotification, setRecSendingNotification] = useState<boolean>(false);
  const [confirmingPayment, setConfirmingPayment] = useState<boolean>(false);

  useEffect(() => {
    if (!selectedLead?.id) return;
    setRecAssignProfDropdownOpen(false);
  }, [selectedLead?.id]);

  function recurringAssignedProfessorForLead(lead: AtendimentoLeadListItem | null): { name: string; phone: string } | null {
    if (!lead) return null;
    const nm = String((lead as any)?.recurring_class_professor_name ?? "").trim();
    const ph = String((lead as any)?.recurring_class_professor_phone ?? "").trim();
    if (!nm && !ph) return null;
    const fallback = EXPERIMENTAL_PROFESSOR_OPTIONS_CLIENT.find((p) => p.phone === ph && p.name === nm)
      || EXPERIMENTAL_PROFESSOR_OPTIONS_CLIENT.find((p) => p.phone === ph)
      || EXPERIMENTAL_PROFESSOR_OPTIONS_CLIENT.find((p) => p.name.toLowerCase() === nm.toLowerCase());
    return fallback ? { name: fallback.name, phone: fallback.phone } : { name: nm, phone: ph };
  }

  async function handleAssignProfessorRecurring(lead: AtendimentoLeadListItem, prof: { name: string; phone: string }) {
    if (recAssigningProfessor) return;
    setRecAssigningProfessor(true);
    try {
      const res = await fetch(`/api/atendimento/leads/${encodeURIComponent(lead.id)}/experimental-booking/assign-professor`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ professor_name: prof.name, professor_phone: prof.phone, scope: "recurring" }),
      });
      const payload = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!res.ok || !payload?.ok) {
        modalToast.error(payload?.error ?? "Falha ao vincular professor às aulas recorrentes.");
        return;
      }
      setPanelLeads((cur) =>
        cur.map((l) =>
          l.id === lead.id
            ? ({
                ...l,
                recurring_class_professor_name: prof.name,
                recurring_class_professor_phone: prof.phone,
              } as AtendimentoLeadListItem)
            : l,
        ),
      );
      const fresh = await fetch(`/api/atendimento/leads/${encodeURIComponent(lead.id)}?skipEvents=1`, { cache: "no-store" })
        .then(async (r) => (r.ok ? r.json().catch(() => null) : null))
        .catch(() => null) as { ok?: boolean; lead?: Record<string, unknown> | null } | null;
      if (fresh?.ok && fresh.lead?.id) {
        setPanelLeads((cur) => cur.map((l) => (l.id === lead.id ? ({ ...l, ...fresh.lead } as AtendimentoLeadListItem) : l)));
      }
      modalToast.success("Professor vinculado às aulas recorrentes.");
    } finally {
      setRecAssigningProfessor(false);
    }
  }

  async function handleSendRecurringDisparo(lead: AtendimentoLeadListItem) {
    if (recSendingNotification) return;
    if (!hasLeadConfirmedPaymentForRecurringNotificationsClient(lead)) {
      modalToast.warning("Confirme o pagamento pelo painel antes de disparar as notificações da aula recorrente.");
      return;
    }
    const phone = String(lead?.phone ?? "").trim();
    if (!phone) {
      modalToast.warning("Registro não possui telefone cadastrado.");
      return;
    }
    const recProf = recurringAssignedProfessorForLead(lead);
    if (!recProf) {
      modalToast.warning("Selecione o professor das aulas recorrentes antes de disparar.");
      return;
    }
    setRecSendingNotification(true);
    try {
      const res = await fetch(`/api/atendimento/leads/${encodeURIComponent(lead.id)}/send-recurring-notification`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
      const payload = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!res.ok || !payload?.ok) {
        modalToast.error(payload?.error ?? "Falha ao disparar lembretes da aula recorrente.");
        return;
      }
      modalToast.success("Disparo recorrente realizado. WhatsApp enviado para aluno e professor.");
      const fresh = await fetch(`/api/atendimento/leads/${encodeURIComponent(lead.id)}?skipEvents=1`, { cache: "no-store" })
        .then(async (r) => (r.ok ? r.json().catch(() => null) : null))
        .catch(() => null) as { ok?: boolean; lead?: Record<string, unknown> | null } | null;
      if (fresh?.ok && fresh.lead?.id) {
        setPanelLeads((cur) => cur.map((l) => (l.id === lead.id ? ({ ...l, ...fresh.lead } as AtendimentoLeadListItem) : l)));
      }
    } finally {
      setRecSendingNotification(false);
    }
  }

  async function handleSendRecurringGroupNotificationPair(pairId: string) {
    if (experimentalGroupSendingNotificationPairId || experimentalGroupConfirmingPairId) return;
    const normalizedPairId = String(pairId ?? "").trim();
    if (!normalizedPairId) return;

    const pair = experimentalGroupFormPairs.find((item) => item.pairId === normalizedPairId) ?? null;
    if (!pair || pair.members.length === 0) {
      modalToast.warning("A turma precisa ter pelo menos um registro atribuído.");
      return;
    }

    const recurringSlot = pair.recurringSlot;
    const recurringProfessorConfigured =
      Boolean(String(recurringSlot?.professorName ?? "").trim()) ||
      Boolean(String(recurringSlot?.professorPhone ?? "").trim());
    const recurringScheduleConfigured =
      Boolean(String(recurringSlot?.weekday ?? "").trim()) &&
      Boolean(String(recurringSlot?.professor_time ?? "").trim());

    if (!recurringProfessorConfigured || !recurringScheduleConfigured) {
      modalToast.warning(
        "Selecione o professor e configure o dia e horário da turma recorrente antes de disparar agora.",
      );
      return;
    }

    setExperimentalGroupActionMenuPairId("");
    setExperimentalGroupSendingNotificationPairId(normalizedPairId);
    try {
      let successCount = 0;
      let failedCount = 0;
      let firstFailureMessage = "";

      for (const member of pair.members) {
        const lead = await loadLeadForExperimentalGroupAction(member.lead_id, { forceRefresh: true });
        if (!lead) {
          failedCount += 1;
          if (!firstFailureMessage) {
            firstFailureMessage = "Nao foi possível carregar um dos registros da turma.";
          }
          continue;
        }

        const response = await fetch(
          `/api/atendimento/leads/${encodeURIComponent(member.lead_id)}/send-recurring-notification`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
          },
        );
        const payload = (await response.json().catch(() => null)) as
          | { ok?: boolean; error?: string | null }
          | null;

        if (response.ok && payload?.ok) {
          successCount += 1;
          continue;
        }

        failedCount += 1;
        if (!firstFailureMessage) {
          firstFailureMessage = String(payload?.error ?? "").trim() || "Falha ao disparar a notificacao.";
        }
      }

      await Promise.all([
        loadExperimentalGroupSettings(true),
        loadPanelLeads(),
        loadSummary({ silent: true }),
      ]);

      if (successCount > 0 && failedCount === 0) {
        modalToast.success(
          `Disparo recorrente realizado para ${successCount} registro(s) da turma.`,
        );
        return;
      }

      if (successCount > 0) {
        modalToast.warning(
          [
            `Envio parcial: ${successCount} disparo(s) realizado(s) e ${failedCount} falha(s).`,
            firstFailureMessage ? `Motivo principal: ${firstFailureMessage}` : "",
          ]
            .filter(Boolean)
            .join(" "),
        );
        return;
      }

      modalToast.error(firstFailureMessage || "Falha ao disparar as notificações da turma recorrente.");
    } finally {
      setExperimentalGroupSendingNotificationPairId("");
    }
  }

  async function handleConfirmPayment(lead: AtendimentoLeadListItem) {
    if (confirmingPayment) return;
    if (!window.confirm("Confirmar pagamento e concluir a matrícula deste registro?")) return;
    setConfirmingPayment(true);
    try {
      const res = await fetch(
        `/api/atendimento/leads/${encodeURIComponent(lead.id)}/confirm-recurring-payment`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        },
      );
      const payload = (await res.json().catch(() => null)) as
        | { ok?: boolean; error?: string; lead?: Record<string, unknown> | null }
        | null;
      if (!res.ok || !payload?.ok) {
        modalToast.error(payload?.error ?? "Falha ao confirmar pagamento.");
        return;
      }
      modalToast.success(
        "Pagamento confirmado. Matrícula concluída e boas-vindas enviada.",
      );
      if (payload?.lead?.id) {
        setPanelLeads((cur) =>
          cur.map((l) =>
            l.id === lead.id
              ? ({ ...l, ...(payload.lead as any) } as AtendimentoLeadListItem)
              : l,
          ),
        );
      } else {
        const fresh = (await fetch(
          `/api/atendimento/leads/${encodeURIComponent(lead.id)}?skipEvents=1`,
          { cache: "no-store" },
        )
          .then(async (r) => (r.ok ? r.json().catch(() => null) : null))
          .catch(() => null)) as
          | { ok?: boolean; lead?: Record<string, unknown> | null }
          | null;
        if (fresh?.ok && fresh.lead?.id) {
          setPanelLeads((cur) =>
            cur.map((l) =>
              l.id === lead.id
                ? ({ ...l, ...fresh.lead } as AtendimentoLeadListItem)
                : l,
            ),
          );
        }
      }
    } catch (_) {
      modalToast.error("Falha ao confirmar pagamento.");
    } finally {
      setConfirmingPayment(false);
    }
  }
  // ---- Controladores do card "Aulas experimentais" (tab Agendamentos) DESKTOP + MOBILE ----
  const [expAssignProfDropdownOpen, setExpAssignProfDropdownOpen] = useState<boolean>(false);
  const [expAssigningProfessor, setExpAssigningProfessor] = useState<boolean>(false);
  const [expSavingLessonLink, setExpSavingLessonLink] = useState<boolean>(false);
  const [expSendingNotification, setExpSendingNotification] = useState<boolean>(false);
  const [expCancellingBookingId, setExpCancellingBookingId] = useState<string | null>(null);
  const [expSendingPostAttendanceId, setExpSendingPostAttendanceId] = useState<string | null>(null);
  const [expLessonLinkDraftByLeadId, setExpLessonLinkDraftByLeadId] = useState<Record<string, string>>({});

  const experimentalLessonLinkDraft = useMemo<string>(() => {
    const current = expLessonLinkDraftByLeadId[selectedLead?.id ?? ""];
    if (typeof current === "string") return current;
    return experimentalLessonLinkForLead(selectedLead);
  }, [expLessonLinkDraftByLeadId, selectedLead]);

  useEffect(() => {
    if (!selectedLead?.id) return;
    setExpAssignProfDropdownOpen(false);
    setExpLessonLinkDraftByLeadId((prev) => {
      if (typeof prev[selectedLead.id] === "string") return prev;
      return { ...prev, [selectedLead.id]: experimentalLessonLinkForLead(selectedLead) };
    });
  }, [selectedLead?.id]);

  const experimentalLockedProf = useMemo<boolean>(() => {
    return experimentalHasAnyDisparoConcluido(selectedLead);
  }, [selectedLead]);

  async function handleAssignProfessorExperimental(lead: AtendimentoLeadListItem, prof: { name: string; phone: string }) {
    if (expAssigningProfessor) return;
    if (experimentalLockedProf) {
      modalToast.warning("Professor não pode ser alterado após o disparo ser realizado.");
      return;
    }
    setExpAssigningProfessor(true);
    try {
      const res = await fetch(`/api/atendimento/leads/${encodeURIComponent(lead.id)}/experimental-booking/assign-professor`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ professor_name: prof.name, professor_phone: prof.phone, scope: "experimental" }),
      });
      const payload = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!res.ok || !payload?.ok) {
        modalToast.error(payload?.error ?? "Falha ao vincular professor à aula experimental.");
        return;
      }
      setPanelLeads((cur) =>
        cur.map((l) =>
          l.id === lead.id
            ? ({
                ...l,
                experimental_class_professor_name: prof.name,
                experimental_class_professor_phone: prof.phone,
              } as AtendimentoLeadListItem)
            : l,
        ),
      );
      const fresh = await fetch(`/api/atendimento/leads/${encodeURIComponent(lead.id)}?skipEvents=1`, { cache: "no-store" })
        .then(async (r) => (r.ok ? r.json().catch(() => null) : null))
        .catch(() => null) as { ok?: boolean; lead?: Record<string, unknown> | null } | null;
      if (fresh?.ok && fresh.lead?.id) {
        setPanelLeads((cur) => cur.map((l) => (l.id === lead.id ? ({ ...l, ...fresh.lead } as AtendimentoLeadListItem) : l)));
      }
      modalToast.success("Professor vinculado à aula experimental.");
    } finally {
      setExpAssigningProfessor(false);
    }
  }

  async function handleSaveLessonLinkExperimental(lead: AtendimentoLeadListItem) {
    if (expSavingLessonLink) return;
    if (isLeadMarkedForExperimentalGroup(lead)) {
      modalToast.warning(
        "Para turma experimental em grupo, adicione o link no modal da turma em grupo.",
      );
      return;
    }
    const saved = experimentalLessonLinkForLead(lead);
    const draft = experimentalLessonLinkDraft.trim();
    if (experimentalLockedProf) {
      modalToast.warning("Link não pode ser alterado após o disparo ser realizado.");
      return;
    }
    if (!draft && !saved) {
      modalToast.warning("Informe o link da aula antes de salvar.");
      return;
    }
    if (draft === saved) {
      modalToast.info("Nenhuma alteração no link da aula.");
      return;
    }
    const bookingId = experimentalBookingIdForLead(lead);
    const safeBookingId = bookingId || `draft-${lead.id}`;
    setExpSavingLessonLink(true);
    try {
      const res = await fetch(`/api/atendimento/bookings/${encodeURIComponent(safeBookingId)}/lesson-link`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lessonLink: draft || null,
          leadId: lead.id,
          conversationId: String((lead as any).conversation_id ?? "").trim() || null,
        }),
      });
      const payload = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!res.ok || !payload?.ok) {
        modalToast.error(payload?.error ?? "Falha ao salvar o link da aula.");
        return;
      }
      const fresh = await fetch(`/api/atendimento/leads/${encodeURIComponent(lead.id)}?skipEvents=1`, { cache: "no-store" })
        .then(async (r) => (r.ok ? r.json().catch(() => null) : null))
        .catch(() => null) as { ok?: boolean; lead?: Record<string, unknown> | null } | null;
      if (fresh?.ok && fresh.lead?.id) {
        setPanelLeads((cur) => cur.map((l) => (l.id === lead.id ? ({ ...l, ...fresh.lead } as AtendimentoLeadListItem) : l)));
      }
      modalToast.success(draft ? "Link da aula salvo." : "Link da aula removido.");
    } finally {
      setExpSavingLessonLink(false);
    }
  }

  async function handleSendStudentNotificationExperimental(
    lead: AtendimentoLeadListItem,
    options?: { silent?: boolean },
  ): Promise<{ ok: boolean; error?: string }> {
    if (expSendingNotification) {
      return { ok: false, error: "Outro disparo experimental ja esta em andamento." };
    }
    const professorOk = experimentalAssignedProfessorForLead(lead);
    const linkOk = experimentalLessonLinkForLead(lead);
    if (!professorOk) {
      const message = "Selecione o professor responsável antes de disparar agora.";
      if (!options?.silent) {
        modalToast.warning(message);
      }
      return { ok: false, error: message };
    }
    if (!linkOk) {
      const message = "Adicione o link da aula experimental antes de disparar a notificação.";
      if (!options?.silent) {
        modalToast.warning(message);
      }
      return { ok: false, error: message };
    }
    if (!String(lead.phone ?? "").trim()) {
      const message = "Registro não possui telefone cadastrado para receber a notificação.";
      if (!options?.silent) {
        modalToast.warning(message);
      }
      return { ok: false, error: message };
    }
    const bookingId = experimentalBookingIdForLead(lead);
    const safeBookingId = bookingId || `draft-${lead.id}`;
    setExpSendingNotification(true);
    try {
      const res = await fetch(`/api/atendimento/bookings/${encodeURIComponent(safeBookingId)}/send-student-notification`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          leadId: lead.id,
          conversationId: String((lead as any).conversation_id ?? "").trim() || null,
        }),
      });
      const payload = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        student_notification_sent?: boolean;
        attendant_notification_sent?: boolean;
      } | null;
      if (!res.ok || !payload?.ok) {
        const message = payload?.error ?? "Falha ao disparar as notificações.";
        if (!options?.silent) {
          modalToast.error(message);
        }
        return { ok: false, error: message };
      }
      const fresh = await fetch(`/api/atendimento/leads/${encodeURIComponent(lead.id)}?skipEvents=1`, { cache: "no-store" })
        .then(async (r) => (r.ok ? r.json().catch(() => null) : null))
        .catch(() => null) as { ok?: boolean; lead?: Record<string, unknown> | null } | null;
      if (fresh?.ok && fresh.lead?.id) {
        setPanelLeads((cur) => cur.map((l) => (l.id === lead.id ? ({ ...l, ...fresh.lead } as AtendimentoLeadListItem) : l)));
      }
      if (!options?.silent) {
        modalToast.success("Notificações disparadas.");
      }
      return { ok: true };
    } catch (error: any) {
      const message = String(error?.message ?? error ?? "Falha ao disparar as notificações.");
      if (!options?.silent) {
        modalToast.error(message);
      }
      return { ok: false, error: message };
    } finally {
      setExpSendingNotification(false);
    }
  }

  async function handleCancelExperimentalBooking(lead: AtendimentoLeadListItem) {
    const bk = (lead as any).experimental_class_booking as any;
    const bookingId = String(bk?.id ?? "").trim();
    const statusRaw = String(bk?.status ?? "").trim().toLowerCase();
    if (!bookingId) {
      modalToast.warning("Nenhum agendamento encontrado para cancelar.");
      return;
    }
    if (statusRaw === "cancelled") {
      modalToast.info("Agendamento já está cancelado.");
      return;
    }
    if (statusRaw !== "scheduled") {
      modalToast.warning("Apenas agendamentos confirmados podem ser cancelados.");
      return;
    }
    const assigned = experimentalAssignedProfessorForLead(lead);
    if (!assigned) {
      modalToast.error("Selecione o professor responsável antes de cancelar o agendamento.");
      return;
    }
    if (!window.confirm("Deseja realmente cancelar este agendamento de aula experimental?")) {
      return;
    }
    try {
      setExpCancellingBookingId(bookingId);
      const res = await fetch(`/api/atendimento/bookings/${encodeURIComponent(bookingId)}/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          leadId: lead.id,
          conversationId: String((lead as any).conversation?.id ?? (lead as any).conversation_id ?? "").trim() || null,
          professorDate: bk?.professor_date ?? null,
          professorTime: bk?.professor_time ?? null,
          professorStartAt: bk?.professor_start_at ?? null,
          leadDate: bk?.lead_date ?? null,
          leadTime: bk?.lead_time ?? null,
          leadTimeZone: bk?.lead_timezone ?? null,
          professorTimeZone: bk?.professor_timezone ?? ATENDIMENTO_PROFESSOR_TIME_ZONE,
        }),
      });
      const payload = (await res.json().catch(() => null)) as
        | { ok?: boolean; error?: string; message?: string | null }
        | null;
      if (!res.ok || !payload?.ok) {
        if (payload?.error === "missing_experimental_professor_for_cancel") {
          modalToast.error(
            payload?.message ??
              "Selecione o professor responsável antes de cancelar o agendamento.",
          );
        } else {
          modalToast.error(payload?.error ?? "Falha ao cancelar agendamento.");
        }
        return;
      }
      setPanelLeads((cur) =>
        cur.map((l) => {
          if (l.id !== lead.id) return l;
          const next = { ...l } as any;
          if (next.experimental_class_booking && typeof next.experimental_class_booking === "object") {
            next.experimental_class_booking = {
              ...next.experimental_class_booking,
              status: "cancelled",
            };
          }
          next.latest_experimental_class_cancelled_at = new Date().toISOString();
          next.latest_experimental_class_event = "experimental_class_cancelled";
          next.experimental_class_status = "cancelled";
          return next as AtendimentoLeadListItem;
        }),
      );
      setSummary((cur) => ({
        ...cur,
        aulasExperimentaisAgendadas: Math.max(0, cur.aulasExperimentaisAgendadas - 1),
      }));
      modalToast.success("Agendamento cancelado.");
    } catch (err) {
      modalToast.error(err instanceof Error ? err.message : "Falha ao cancelar agendamento.");
    } finally {
      setExpCancellingBookingId(null);
    }
  }

  async function handleSendExperimentalPostAttendanceMessage(
    lead: AtendimentoLeadListItem,
    options?: { silent?: boolean; skipAttendanceRequirement?: boolean },
  ): Promise<{ ok: boolean; error?: string }> {
    const conversationIdRaw =
      String((lead as any).conversation?.id ?? (lead as any).conversation_id ?? "").trim() || null;
    const phoneRaw = String(lead.phone ?? "").trim();
    const expBestBooking =
      (lead as any).latest_experimental_class_booking ??
      (lead as any).experimental_class_booking ??
      (lead as any).future_experimental_class_booking;
    const bk = expBestBooking as any;
    let att =
      String(bk?.attendance_status ?? (lead as any).experimental_class_attendance_status ?? "").trim();
    if (!att && !options?.skipAttendanceRequirement) {
      const bookingIdCandidate =
        String(bk?.id ?? (lead as any).experimental_class_booking_id ?? "").trim() ||
        `draft-${String(lead.id ?? "").trim()}`;
      if (bookingIdCandidate && bookingIdCandidate !== "draft-") {
        try {
          const resAtt = await fetch(`/api/atendimento/bookings/${encodeURIComponent(bookingIdCandidate)}/attendance`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              attendance: "attended",
              leadId: String(lead.id ?? "").trim() || null,
              conversationId: conversationIdRaw,
              skipPostAttendanceMessage: true,
            }),
          });
          if (resAtt.ok) {
            att = "attended";
          }
        } catch {
          att = "";
        }
      }
    }
    if (!att && options?.skipAttendanceRequirement) {
      att = "attended";
    }
    if (!att) {
      const message =
        "Marque o comparecimento da aula experimental antes de enviar a mensagem de matrícula.";
      if (!options?.silent) {
        modalToast.warning(message);
      }
      return { ok: false, error: message };
    }
    if (!conversationIdRaw) {
      const message = "Nenhuma conversa vinculada a este registro para enviar a mensagem.";
      if (!options?.silent) {
        modalToast.warning(message);
      }
      return { ok: false, error: message };
    }
    if (!phoneRaw) {
      const message = "Registro não possui telefone cadastrado para receber a mensagem.";
      if (!options?.silent) {
        modalToast.warning(message);
      }
      return { ok: false, error: message };
    }
    const lockKey = `post-att::${lead.id}::${phoneRaw}`;
    const lockNow = Date.now();
    const lockLast = postAttendanceSendLocksRef.current.get(lockKey) ?? 0;
    if (lockLast > 0 && lockNow - lockLast < 45_000) {
      return { ok: false, error: "Mensagem de matrícula ainda está em janela de bloqueio." };
    }
    postAttendanceSendLocksRef.current.set(lockKey, lockNow);
    if (expSendingPostAttendanceId) {
      return { ok: false, error: "Outro envio de matrícula já está em andamento." };
    }
    const nowIso = new Date().toISOString();
    setExpSendingPostAttendanceId(lead.id);
    try {
      const safeOrigin =
        typeof window !== "undefined" && window?.location?.origin ? String(window.location.origin) : "https://www.autobot.business";
      const [message] = buildExperimentalClassPostAttendanceWhatsAppMessages(String(lead.full_name ?? "").trim(), {
        phone: phoneRaw,
        baseUrl: safeOrigin || "https://www.autobot.business",
      });
      const res = await fetch(`/api/atendimento/conversas/${encodeURIComponent(conversationIdRaw)}/send`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content_text: String(message ?? "").trim(),
          is_post_attendance_matricula_message: true,
        }),
      });
      const payload = (await res.json().catch(() => null)) as
        | { ok?: boolean; error?: string; message?: Record<string, unknown> | null }
        | null;
      if (!res.ok || !payload?.ok) {
        const message = payload?.error ?? "Falha ao enviar a mensagem de matrícula.";
        if (!options?.silent) {
          modalToast.error(message);
        }
        return { ok: false, error: message };
      }
      setPanelLeads((cur) =>
        cur.map((l) => {
          if (l.id !== lead.id) return l;
          const next = { ...l } as any;
          next.experimental_class_post_attendance_message_sent_at = nowIso;
          next.experimental_class_attendance_status = next.experimental_class_attendance_status || att;
          next.last_interaction_at = nowIso;
          next.updated_at = nowIso;
          if (typeof next.experimental_class_booking === "object" && next.experimental_class_booking) {
            next.experimental_class_booking = {
              ...next.experimental_class_booking,
              post_attendance_message_sent_at: nowIso,
              attendance_status: next.experimental_class_booking.attendance_status || att,
            };
          }
          if (typeof next.latest_experimental_class_booking === "object" && next.latest_experimental_class_booking) {
            next.latest_experimental_class_booking = {
              ...next.latest_experimental_class_booking,
              post_attendance_message_sent_at: nowIso,
              attendance_status: next.latest_experimental_class_booking.attendance_status || att,
            };
          }
          return next as AtendimentoLeadListItem;
        }),
      );
      if (!options?.silent) {
        modalToast.success("Mensagem de matrícula enviada.");
      }
      return { ok: true };
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Falha ao enviar a mensagem de matrícula.";
      if (!options?.silent) {
        modalToast.error(message);
      }
      return { ok: false, error: message };
    } finally {
      setExpSendingPostAttendanceId(null);
    }
  }

  const applyFiltersToLeads = (
    leads: AtendimentoLeadListItem[],
    f: LeadFilters,
  ): AtendimentoLeadListItem[] => {
    // ================== FONTE 0 DA VERDADE: DIRETO DA URL (window.location) ==================
    // User pediu explicitamente: "Muda a url, força o registro a aparecer".
    // Essa é a garantia NUCLEAR. Mesmo que f.quickStatusList seja apagado por
    // spread/reset acidental, SE A URL TIVER ?quickStatusList=quick__matriculado
    // OU ?quick=matriculado, o filtro FUNCIONA MESMO ASSIM.
    // ----------------------------------------------------------------------------------------
    let urlQuickIds: string[] = [];
    if (typeof window !== "undefined") {
      try {
        const qs = new URLSearchParams(window.location.search);
        const raw = qs.get("quickStatusList") ?? qs.get("quick") ?? qs.get("qs") ?? "";
        if (raw) {
          const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
          for (const p of parts) {
            if (!p) continue;
            if (p.startsWith("quick__")) urlQuickIds.push(p);
            else urlQuickIds.push(`quick__${p}`);
          }
          urlQuickIds = Array.from(new Set(urlQuickIds));
        }
      } catch {}
    }
    const hasQuickUrl = urlQuickIds.length > 0;
    const hasAnyFilter = (() => {
      const vals = [
        f.statusList.length,
        f.stageList.length,
        f.countries.length,
        f.states.length,
        f.onlyWithUnread,
        f.onlyWithPhone,
        f.onlyWithEmail,
        f.onlyWithScheduledClass,
        f.onlyWithContract,
        f.createdFrom,
        f.createdTo,
        f.bookingDateFrom,
        f.bookingDateTo,
        f.bookingProfessorName,
        f.bookingPhone ?? "",
        f.bookingPhoneDigits ?? "",
        Array.isArray(f.bookingLeadIds) ? f.bookingLeadIds.length : 0,
        Array.isArray((f as any).quickStatusList) ? (f as any).quickStatusList.length : 0,
        urlQuickIds.length,
      ];
      return vals.some((v) => (typeof v === "number" ? v > 0 : typeof v === "boolean" ? v : Boolean(String(v ?? "").trim())));
    })();
    if (!hasAnyFilter) return leads;
    const statusMatches = (statusId: string, l: AtendimentoLeadListItem): boolean => {
      const st = String(l.status ?? "").trim().toLowerCase();
      const fs = String(l.funnel_stage ?? "").trim().toLowerCase();
      const sid = String(statusId ?? "").trim().toLowerCase();
      if (!sid) return false;
      return st === sid || fs === sid;
    };

    // ===== DETECT TEACHER KEY (MESMO ALGORITMO do endpoint /programacao-diaria L520-L576) =====
    // Match robusto por NOME SUBSTRING (lucas brum / nathan camargo / variantes) OU
    // 4 ÚLTIMOS DÍGITOS do TELEFONE (9407 = LB, 0166 = NC). Fallback "PN" = professor não atribuído.
    // Essa função garante alinhamento EXATO entre "o que o modal mostra" e "o que o filtro encontra".
    const detectTeacherKeyFromRow = (nameRaw: string | null | undefined, phoneRaw: string | null | undefined): "LB" | "NC" | "PN" => {
      const name = String(nameRaw ?? "").trim().toUpperCase();
      const phone = String(phoneRaw ?? "").replace(/\D/g, "");
      const last4 = phone.length >= 4 ? phone.slice(-4) : "";

      // 4 últimos dígitos (MAIS ROBUSTO, telefone não tem typos)
      if (last4 === "9407") return "LB"; // Lucas Brum
      if (last4 === "0166") return "NC"; // Nathan Camargo

      // Nome substring (contra typos "LUCAS BRUM", "LUCAS B.", "NATHAM", "NATAN" etc)
      if (name.includes("LUCAS") && name.includes("BRUM")) return "LB";
      if (name.includes("LUCAS BRUM")) return "LB";
      if (name.includes("LUCAS")) {
        // Evita falso positivo "Lucas XYZ" — se tem só "Lucas" sem outro sobrenome forte, pede também não ter "Camargo"
        if (!name.includes("CAMARGO")) return "LB";
      }
      if (name.includes("NATHAN") || name.includes("NATAN") || name.includes("NATHAM")) return "NC";
      if (name.includes("CAMARGO")) return "NC";

      // Nenhum match → Professor Não Atribuído (PN).
      // IMPORTANTE: NÃO retorna null. Toda aula no modal tem UM professor (mesmo que "não atribuído").
      return "PN";
    };
    const PROF_NAMES: Record<"LB" | "NC" | "PN", string> = {
      LB: "Lucas Brum",
      NC: "Nathan Camargo",
      PN: "Professor não atribuído",
    };
    const PROF_PHONES: Record<"LB" | "NC" | "PN", string> = {
      LB: "+55 65 9807-9407",
      NC: "+55 65 9952-0166",
      PN: "Número indisponível",
    };

    // Helper: gera TODAS as datas YYYY-MM-DD no intervalo [from, to] (inclusivo) cujo weekday bate (se weekday != null)
    // Usa a norma: 0 = sun, 1 = mon, 2 = tue, 3 = wed, 4 = thu, 5 = fri, 6 = sat
    const datesInRangeByWeekday = (fromISO: string, toISO: string, weekdayNumber: number | null): string[] => {
      const startStr = String(fromISO ?? "").slice(0, 10);
      const endStr = String(toISO ?? "").slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(startStr) || !/^\d{4}-\d{2}-\d{2}$/.test(endStr)) return [];
      const out: string[] = [];
      const [ys, ms, ds] = startStr.split("-").map(Number);
      const [ye, me, de] = endStr.split("-").map(Number);
      let d = new Date(ys, ms - 1, ds);
      const endD = new Date(ye, me - 1, de);
      if (Number.isNaN(d.getTime()) || Number.isNaN(endD.getTime())) return [];
      // Safe-loop: máximo de 365 iterações (1 ano)
      let guard = 0;
      while (d <= endD && guard++ < 366) {
        const wd = d.getDay();
        if (weekdayNumber === null || wd === weekdayNumber) {
          const yyyy = d.getFullYear();
          const mm = String(d.getMonth() + 1).padStart(2, "0");
          const dd = String(d.getDate()).padStart(2, "0");
          out.push(`${yyyy}-${mm}-${dd}`);
        }
        d.setDate(d.getDate() + 1);
      }
      return out;
    };
    const weekdayToNum = (w: string | null | undefined): number | null => {
      const s = String(w ?? "").trim().toLowerCase();
      if (!s) return null;
      if (s.startsWith("sun") || s.startsWith("dom")) return 0;
      if (s.startsWith("mon") || s.startsWith("seg")) return 1;
      if (s.startsWith("tue") || s.startsWith("ter")) return 2;
      if (s.startsWith("wed") || s.startsWith("qua")) return 3;
      if (s.startsWith("thu") || s.startsWith("qui")) return 4;
      if (s.startsWith("fri") || s.startsWith("sex")) return 5;
      if (s.startsWith("sat") || s.startsWith("sab")) return 6;
      return null;
    };

    // Helper: extrai TODOS os professores/datas de AULA (TANTO EXPERIMENTAIS composite/flat QUANTO RECORRENTES).
    // Agora também:
    //  - Recebe bookingFrom / bookingTo para CALCULAR datas semanais recorrentes (weekday) DENTRO do intervalo
    //    → resolve o bug que "recorrente com weekday sat não tinha nenhuma data no 26/09 e o filtro rejeitava".
    //  - Usa detectTeacherKeyFromRow para MESMO algoritmo do modal programação-do-dia
    //    → resolve bug de "nome vazio (null) vira PN" e match por 4 dígitos/variações de nome
    //  - Experimental tabela (composite) com assigned_professor_name=null também cai corretamente em PN.
    const getAulaProfDateList = (
      l: AtendimentoLeadListItem,
      rangeFrom?: string | null,
      rangeTo?: string | null,
    ): Array<{ date: string; profName: string; profPhone: string; status: string; key: "LB" | "NC" | "PN" }> => {
      const out: Array<{ date: string; profName: string; profPhone: string; status: string; key: "LB" | "NC" | "PN" }> = [];
      const push = (dateStr: string, nm: string | null | undefined, ph: string | null | undefined, status: string | null | undefined) => {
        const key = detectTeacherKeyFromRow(nm, ph);
        const dateClean = String(dateStr ?? "").trim().slice(0, 10);
        out.push({
          date: dateClean,
          profName: nm && String(nm).trim() ? String(nm).trim() : PROF_NAMES[key],
          profPhone: ph && String(ph).trim() ? String(ph).trim() : PROF_PHONES[key],
          status: String(status ?? "").trim().toLowerCase(),
          key,
        });
      };

      // ========== FONTE 1A: EXPERIMENTAIS COMPOSITE (tabela atendimento_experimental_class_bookings) ==========
      const b1 = (l as any)?.experimental_class_booking as any;
      const b2 = (l as any)?.latest_experimental_class_booking as any;
      const b3 = (l as any)?.future_experimental_class_booking as any;
      for (const b of [b1, b2, b3]) {
        if (!b) continue;
        const dt = String(b?.professor_date ?? b?.lead_date ?? "").trim().slice(0, 10);
        const nm = String(b?.assigned_professor_name ?? "").trim() || null;
        const ph = String(b?.assigned_professor_phone ?? "").trim() || null;
        const st = String(b?.status ?? "").trim();
        if (dt) push(dt, nm, ph, st);
        else if (nm || ph) push("", nm, ph, st);
      }

      // ========== FONTE 1B: EXPERIMENTAIS FLAT (colunas experimental_class_* direto no atendimento_leads) ==========
      {
        const dt = String((l as any)?.experimental_class_professor_date ?? (l as any)?.experimental_class_lead_date ?? "").trim().slice(0, 10);
        const nm = String((l as any)?.experimental_class_professor_name ?? "").trim() || null;
        const ph = String((l as any)?.experimental_class_professor_phone ?? "").trim() || null;
        const st = String((l as any)?.experimental_class_status ?? l?.funnel_stage ?? "").trim();
        if (dt || nm || ph) push(dt, nm, ph, st);
      }

      // ========== FONTE 2: RECORRENTES (Aluno) ==========
      {
        const nmRaw = String((l as any)?.recurring_class_professor_name ?? "").trim() || null;
        const phRaw = String((l as any)?.recurring_class_professor_phone ?? "").trim() || null;
        const st = String((l as any)?.recurring_class_status ?? l?.funnel_stage ?? "").trim();
        const weekdayNum = weekdayToNum((l as any)?.recurring_class_weekday ?? (l as any)?.recurring_class_weekday_label);
        const hasRec = Boolean(
          nmRaw || phRaw || weekdayNum !== null ||
          (l.funnel_stage && ["aluno", "matriculado", "matricula_confirmada", "aluno_recorrente_cadastrado", "pagamento_pendente_confirmacao"].includes(l.funnel_stage)),
        );
        if (!hasRec) {
          // ok
        } else {
          // Coleta datas FIXAS (as que existem como colunas)
          const fixedDates: string[] = [];
          const pushD = (v: unknown) => {
            const s = String(v ?? "").trim();
            if (!s) return;
            let dstr = "";
            if (/^\d{4}-\d{2}-\d{2}/.test(s)) dstr = s.slice(0, 10);
            else {
              const d = new Date(s);
              if (!Number.isNaN(d.getTime())) {
                const yyyy = d.getFullYear();
                const mm = String(d.getMonth() + 1).padStart(2, "0");
                const dd = String(d.getDate()).padStart(2, "0");
                dstr = `${yyyy}-${mm}-${dd}`;
              }
            }
            if (dstr) fixedDates.push(dstr);
          };
          // Colunas FÍSICAS EXISTENTES (confirmadas no Supabase query):
          pushD((l as any)?.recurring_class_created_at);
          // Tenta pushD também nas colunas que podem ou não existir (sem try/catch, só acessa como any — ignora null/undefined)
          pushD((l as any)?.recurring_class_next_date);
          pushD((l as any)?.recurring_class_last_date);
          pushD((l as any)?.next_charge_date);
          pushD((l as any)?.recurring_payment_next_date);

          const uniqFixed = Array.from(new Set(fixedDates.filter(Boolean)));

          // ===== INJEÇÃO SEMANAL: calcula dias do rangeFrom..rangeTo (se vierem) que batem com weekday =====
          // Esse é o PONTO CRÍTICO do bug: recorrente weekday=sat criada em 24/09 (quinta) para começar em 26/09 (sábado)
          // — NÃO tinha nenhuma data fixa igual a 26/09, então o dateInRange sempre falhava.
          // Agora, se tiver bookingFrom/To e weekday, geramos TODAS as datas do intervalo com aquele weekday.
          if (rangeFrom && rangeTo && weekdayNum !== null) {
            const weekly = datesInRangeByWeekday(rangeFrom, rangeTo, weekdayNum);
            for (const d of weekly) uniqFixed.push(d);
          }
          // Fallback: se tiver rangeFrom/To mas SEM weekday (improvável mas seguro), puxa TUDO do intervalo
          else if (rangeFrom && rangeTo && weekdayNum === null && uniqFixed.length === 0) {
            const all = datesInRangeByWeekday(rangeFrom, rangeTo, null);
            for (const d of all) uniqFixed.push(d);
          }

          const uniq = Array.from(new Set(uniqFixed.filter(Boolean)));
          if (uniq.length > 0) {
            for (const dt of uniq) push(dt, nmRaw, phRaw, st);
          } else {
            // Sem datas — pode ser que o filtro não tenha from/to (só filtra professor). Push date vazio.
            push("", nmRaw, phRaw, st);
          }
        }
      }

      return out;
    };
    const normName = (s: string) => String(s ?? "").trim().toLowerCase();
    const normPhone = (s: string) => String(s ?? "").replace(/\D+/g, "");
    const includesProf = (
      profRow: { profName: string; profPhone: string; key?: "LB" | "NC" | "PN" },
      target: { name: string; phone: string; phoneDigitsOnly: string },
    ): boolean => {
      // === FASE 1: detectTeacherKey IGUAL no ROW e no TARGET (robusto e MESMO algorítmo do modal)
      // Essa é a MELHOR camada. Se o professor é LB no ROW e LB no TARGET → match imediato (mesmo se nomes/phones
      // forem formatados de forma diferente ou um lado for vazio e tivermos apenas key via fallback).
      const rowKey: "LB" | "NC" | "PN" =
        profRow.key && ["LB", "NC", "PN"].includes(profRow.key)
          ? profRow.key
          : detectTeacherKeyFromRow(profRow.profName, profRow.profPhone);
      const tgtKey: "LB" | "NC" | "PN" = target.name || target.phone || target.phoneDigitsOnly
        ? detectTeacherKeyFromRow(target.name, target.phone || target.phoneDigitsOnly)
        : "PN";
      if (rowKey === tgtKey) return true;

      // === FASE 2 (fallback): match por telefone digits only (melhor que nome)
      if (target.phoneDigitsOnly) {
        const rp = normPhone(profRow?.profPhone ?? "");
        if (rp && (rp.includes(target.phoneDigitsOnly) || target.phoneDigitsOnly.includes(rp))) return true;
      }
      // === FASE 3 (fallback): match por nome substring
      const tn = normName(target.name);
      const rn = normName(profRow?.profName ?? "");
      if (tn && rn && (rn === tn || rn.includes(tn) || tn.includes(rn))) return true;
      return false;
    };
    const dateInRange = (dt: string, from: string, to: string): boolean => {
      const d = String(dt ?? "").trim().slice(0, 10);
      if (!d) return false;
      if (from && d < from) return false;
      if (to && d > to) return false;
      return true;
    };
    // ==== CORREÇÃO: filtro De/Até do calendário AGORA É SÓ SOBRE AULAS (experimental + recorrente)
    // = OU, SE NÃO TIVER AULA NENHUMA, data de cadastro do lead (fallback).
    // (A versão anterior era WIDE DEMAIS: updated_at, mensagens, histórico, tudo entrava → trazia aulas FORA do período.)
    // Semântica exata do usuário (print: 25/09 → 26/09):
    //   "Só registros QUE TEM AULA DENTRO desse intervalo. Não trazer aulas de FORA."
    const extractAulaDatesOnly = (l: AtendimentoLeadListItem): string[] => {
      const rawDates: string[] = [];
      const push = (v: string | undefined | null) => {
        const s = String(v ?? "").trim();
        if (!s) return;
        if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
          rawDates.push(s.slice(0, 10));
        } else {
          const d = new Date(s);
          if (!Number.isNaN(d.getTime())) {
            const yyyy = d.getFullYear();
            const mm = String(d.getMonth() + 1).padStart(2, "0");
            const dd = String(d.getDate()).padStart(2, "0");
            rawDates.push(`${yyyy}-${mm}-${dd}`);
          }
        }
      };
      // 1) AULAS EXPERIMENTAIS: data que FOI ou VAI SER DADA A AULA (professor_date = data real daula)
      const bookingsArr: unknown[] = [];
      if ((l as any)?.experimental_class_booking) bookingsArr.push((l as any).experimental_class_booking);
      if ((l as any)?.latest_experimental_class_booking) bookingsArr.push((l as any).latest_experimental_class_booking);
      if ((l as any)?.future_experimental_class_booking) bookingsArr.push((l as any).future_experimental_class_booking);
      for (const b of bookingsArr) {
        const bb = b as any;
        push(bb?.professor_date);      // ⭐ PRINCIPAL: data da aula para o professor (America/Cuiabá)
        push(bb?.lead_date);           // ⭐ Data da aula para o aluno (se tz diferente)
        push(bb?.scheduled_at);        // Data/hora agendado (fallback)
        push(bb?.rescheduled_at);
        push(bb?.completed_at);        // Aula concluída
        push(bb?.attendance_marked_at); // Presença marcada
        push(bb?.professor_start_at);  // start ISO (fallback)
        push(bb?.lead_start_at);       // start ISO aluno
      }
      // Flat experimental
      push((l as any)?.experimental_class_professor_date);
      push((l as any)?.experimental_class_lead_date);
      push((l as any)?.experimental_class_lead_date_scheduled_at);
      push((l as any)?.experimental_class_scheduled_at);
      push((l as any)?.experimental_class_attendance_marked_at);
      push((l as any)?.experimental_class_professor_start_at);
      push((l as any)?.experimental_class_lead_start_at);

      // 2) AULAS RECORRENTES (aulas de aluno matriculado) — data das aulas recorrentes
      push((l as any)?.recurring_class_next_date);
      push((l as any)?.recurring_class_last_date);
      push((l as any)?.recurring_payment_next_date);
      push((l as any)?.recurring_payment_last_date);
      push((l as any)?.next_charge_date);
      push((l as any)?.last_charge_date);
      push((l as any)?.schedule_charge_at);
      push((l as any)?.next_renewal_at);

      // FALLBACK (se não tiver NENHUMA data de aula registrada): cai em data de cadastro do lead
      // Assim, recém-lead sem agendamento ainda aparece se a data de cadastro for no período.
      let hasAnyAula = rawDates.length > 0;
      if (!hasAnyAula) {
        push(l.created_at);
        push((l as any)?.converted_at);
      }

      return Array.from(
        new Set(
          rawDates
            .map((s) => String(s ?? "").trim())
            .filter((s) => /^\d{4}-\d{2}-\d{2}$/.test(s)),
        ),
      );
    };

    // ==================== NOVA REGRA DO ZERO: STATUS QUICK (4 opções sintéticas) ====================
    // - quick__experimental_agendada  : tem aula experimental válida agendada (não cancelada)
    // - quick__experimental_incompleta: NÃO É (agendada válida / matrícula incompleta / matriculado)
    //                                   → todo lead do funil que ainda não concluiu experimental
    // - quick__matricula_incompleta   : iniciou matrícula (stage/status pré-matrícula) mas NÃO concluída
    // - quick__matriculado            : matrícula CONCLUÍDA (aluno / contrato assinado / enrollment etc)
    // ================================================================================================
    //
    // BUILD DIRETO SEM CASTS AMBÍGUOS.
    // hasAnyFilter acima lê (f as any).quickStatusList diretamente e dá true mesmo quando o quickSet
    // (antes construído por cast string[]|string) ficava size=0. Isso causava o bug "botão laranja mas
    // lista continuava igual" — pipeline não retornava cedo, filter body não entrava no quick pois
    // quickSet.size === 0, e todos os outros filtros estavam vazios → todo mundo passava.
    // Agora: 3 camadas de fallback + re-check dentro do filter body.
    const buildQuickSetFromSource = (src: unknown): Set<string> => {
      const out = new Set<string>();
      if (!src) return out;
      if (Array.isArray(src)) {
        for (const raw of src) {
          const k = String(raw ?? "").trim();
          if (k) out.add(k);
        }
        if (out.size > 0) return out;
      }
      if (typeof src === "string") {
        const k = src.trim();
        if (k) out.add(k);
      }
      return out;
    };
    // FONTE 0 DA VERDADE (URL): injeta diretamente no quickSet, independente de tudo.
    const quickSet = new Set<string>();
    if (hasQuickUrl) {
      for (const id of urlQuickIds) quickSet.add(id);
    }
    // FONTE 1: propriedade plana do objeto (mais seguro)
    const directArr = Array.isArray((f as any)?.quickStatusList) ? (f as any).quickStatusList as unknown[] : null;
    if (directArr && directArr.length) {
      for (const raw of directArr) {
        const k = String(raw ?? "").trim();
        if (k) quickSet.add(k);
      }
    }
    // FONTE 2: fallback por Object.getOwnPropertyDescriptor (caso spread perca a propriedade mas o objeto ainda a tenha — só segurança)
    if (quickSet.size === 0 && f && typeof f === "object") {
      try {
        const ownDesc = Object.prototype.hasOwnProperty.call(f, "quickStatusList");
        if (ownDesc) {
          const src2 = (f as Record<string, unknown>)["quickStatusList"];
          const tmp = buildQuickSetFromSource(src2);
          tmp.forEach((k) => quickSet.add(k));
        }
      } catch {}
    }
    // FONTE 3: fallback cast antigo (redundante, segurança)
    if (quickSet.size === 0) {
      try {
        const quickRaw = (f as any)?.quickStatusList as string[] | string | undefined;
        const tmp = buildQuickSetFromSource(quickRaw);
        tmp.forEach((k) => quickSet.add(k));
      } catch {}
    }
    // FONTE 4: ÚLTIMA GARANTIA — checa keys "quick__*" em Object.keys(f) e values (nunca se sabe — catch-all total)
    if (quickSet.size === 0 && f && typeof f === "object") {
      try {
        for (const [k, v] of Object.entries(f as Record<string, unknown>)) {
          if (k.startsWith("quick")) {
            const tmp = buildQuickSetFromSource(v);
            tmp.forEach((x) => quickSet.add(x));
          }
        }
      } catch {}
    }

    const stageAndStatusNorm = (l: AtendimentoLeadListItem) => {
      const s1 = String(l.funnel_stage ?? "").trim().toLowerCase();
      const s2 = String((l as any)?.status ?? "").trim().toLowerCase();
      return [s1, s2];
    };
    const hasValidExperimentalBooking = (l: AtendimentoLeadListItem): boolean => {
      const fb = (l as any)?.future_experimental_class_booking as any;
      if (fb) {
        const s = String(fb?.status ?? "").trim().toLowerCase();
        if (s && s !== "cancelled") return true;
      }
      const booking =
        ((l as any)?.latest_experimental_class_booking as any) ??
        ((l as any)?.experimental_class_booking as any);
      if (!booking) return false;
      const bStatus = String(booking?.status ?? "").trim().toLowerCase();
      const attendance = String(booking?.attendance_status ?? "").trim().toLowerCase();
      const source = String(booking?.source ?? "draft").trim().toLowerCase();
      if (source === "draft" || !bStatus || bStatus === "draft") return false;
      if (bStatus === "cancelled" || attendance === "no_show") return false;
      if (["booked", "confirmed", "professor_confirmed", "lead_confirmed"].includes(bStatus)) return true;
      if (attendance === "attended") return true;
      return false;
    };
    const isMatriculado = (l: AtendimentoLeadListItem): boolean => {
      const [st, fs] = stageAndStatusNorm(l);
      const terminalStage = new Set([
        "matricula_confirmada",
        "matriculado",
        "aluno",
        "aluno_recorrente_cadastrado",
        "contrato_assinado",
      ]);
      const terminalStatusFlat = new Set([
        "matricula_confirmada",
        "matriculado",
        "aluno",
        "aluno_recorrente_cadastrado",
        "contrato_assinado",
      ]);
      const sRaw = String(l.status ?? "").trim().toLowerCase();
      const fsRaw = String(l.funnel_stage ?? "").trim().toLowerCase();
      if (
        terminalStage.has(fsRaw) ||
        terminalStatusFlat.has(sRaw) ||
        terminalStage.has(st) ||
        terminalStatusFlat.has(fs)
      ) {
        return true;
      }
      if (
        fsRaw.includes("aluno") ||
        fsRaw.includes("matriculado") ||
        fsRaw.includes("matricula_confirmada") ||
        fsRaw.includes("contrato_assinado") ||
        sRaw.includes("aluno") ||
        sRaw.includes("matriculado") ||
        sRaw.includes("matricula_confirmada") ||
        sRaw.includes("contrato_assinado") ||
        st.includes("aluno") ||
        st.includes("matriculado") ||
        fs.includes("aluno") ||
        fs.includes("matriculado")
      ) {
        return true;
      }

      if (
        Boolean((l as any)?.enrollment_number) ||
        Boolean((l as any)?.contract_signed_at) ||
        String((l as any)?.contract_status ?? "").trim() === "assinado" ||
        Boolean((l as any)?.contract_pdf_url)
      ) {
        return true;
      }
      const contractStatusNorm = String((l as any)?.contract_status ?? "").trim().toLowerCase();
      if (
        contractStatusNorm === "assinado" ||
        contractStatusNorm === "confirmado" ||
        contractStatusNorm === "ativo" ||
        contractStatusNorm.includes("assina") ||
        contractStatusNorm.includes("matricula") ||
        contractStatusNorm.includes("confirmad")
      ) {
        return true;
      }

      const rcs = String((l as any)?.recurring_class_status ?? "").trim().toLowerCase();
      const rw = String((l as any)?.recurring_class_weekday ?? "").trim();
      const rwl = String((l as any)?.recurring_class_weekday_label ?? "").trim();
      const rpt = String((l as any)?.recurring_class_professor_time ?? "").trim();
      const rlt = String((l as any)?.recurring_class_lead_time ?? "").trim();
      const rca = String((l as any)?.recurring_class_created_at ?? "").trim();
      const hasRecurringClass = Boolean(rcs || rw || rwl || rpt || rlt || rca);
      if (hasRecurringClass) return true;
      if (
        rcs === "ativo" ||
        rcs === "confirmado" ||
        rcs === "agendado" ||
        rcs.includes("ativ") ||
        rcs.includes("cadastrad") ||
        rcs.includes("aluno") ||
        rcs.includes("matriculad")
      ) {
        return true;
      }
      if (Number.isFinite(Number((l as any)?.recurring_registration_step))) {
        const step = Number((l as any)?.recurring_registration_step);
        if (step > 0) return true;
      }
      if (String((l as any)?.recurring_registration_step ?? "").trim()) {
        return true;
      }

      const rpn = String((l as any)?.recurring_class_professor_name ?? "").trim();
      const rpp = String((l as any)?.recurring_class_professor_phone ?? "").trim();
      const nrn = String((l as any)?.recurring_payment_next_date ?? (l as any)?.next_charge_date ?? (l as any)?.next_renewal_at ?? "").trim();
      const lrd = String((l as any)?.recurring_payment_last_date ?? (l as any)?.last_charge_date ?? "").trim();
      const hasRecurringPlataforma =
        Boolean(rpn || rpp) ||
        Boolean(nrn) ||
        Boolean(lrd) ||
        Boolean((l as any)?.alunos_entered_at);
      if (hasRecurringPlataforma) return true;

      const pStatus = String((l as any)?.payment_status ?? "").trim().toLowerCase();
      if (
        pStatus === "confirmado" ||
        pStatus === "pago" ||
        pStatus === "matriculado" ||
        pStatus === "assinado" ||
        pStatus === "ativo" ||
        pStatus.includes("confirmad") ||
        pStatus.includes("pag") ||
        pStatus.includes("matriculad") ||
        pStatus.includes("assina") ||
        pStatus.includes("ativ")
      ) {
        return true;
      }
      const planoRaw = String(
        (l as any)?.plano ??
          (l as any)?.recurring_plan ??
          (l as any)?.plano_aluno ??
          (l as any)?.selected_plan ??
          "",
      ).trim();
      if (planoRaw) return true;
      const turmaRaw = String(
        (l as any)?.turma ??
          (l as any)?.class_code ??
          (l as any)?.turma_aluno ??
          "",
      ).trim();
      if (turmaRaw) return true;

      return false;
    };
    const isMatriculaIncompleta = (l: AtendimentoLeadListItem): boolean => {
      const [st, fs] = stageAndStatusNorm(l);
      const incompletos = new Set([
        "pre_cadastro_concluido",
        "matricula_pendente",
        "matricula_pendente_recusada",
        "cadastro_recorrente_pendente_plataforma",
        "contrato_coletando_dados",
        "contrato_aguardando_aceite",
        "pagamento_pendente_confirmacao",
        "pagamento_nao_realizado",
      ]);
      if (incompletos.has(st) || incompletos.has(fs)) return true;
      const hasStartMarker =
        Boolean((l as any)?.contract_created_at) ||
        Boolean((l as any)?.proposta_aceita_em) ||
        Boolean((l as any)?.pre_cadastro_completed_at) ||
        Boolean((l as any)?.pagamento_pendente_valor);
      if (hasStartMarker && !isMatriculado(l)) return true;
      return false;
    };

    return leads.filter((l) => {
      // ===== GARANTIA DE ÚLTIMA INSTÂNCIA (ANTES DE CADA LEAD) =====
      // Se o build inicial do quickSet deu 0 mas a propriedade quickStatusList TEM CONTEÚDO
      // (bug do cast ambíguo → tem que já estar resolvido com as 4 fontes acima),
      // reconstruímos o quickSet AGORA antes de avaliar o lead.
      // Depois de tudo, se quickSet ainda for 0 MAS tem algo em quickStatusList →
      // CAI FORA (return false) p/ evitar cair no bug "todo mundo passa pq stageList/statusList vazios".
      const hasQuickDirect = (() => {
        try {
          const arr = Array.isArray((f as any).quickStatusList) ? (f as any).quickStatusList as unknown[] : null;
          if (arr && arr.length > 0) return true;
          const s = String((f as any).quickStatusList ?? "").trim();
          return Boolean(s);
        } catch {
          return false;
        }
      })();
      if (quickSet.size === 0 && hasQuickDirect) {
        try {
          const arr = Array.isArray((f as any).quickStatusList) ? (f as any).quickStatusList as unknown[] : null;
          if (arr && arr.length) {
            for (const raw of arr) {
              const k = String(raw ?? "").trim();
              if (k) quickSet.add(k);
            }
          } else {
            const s = String((f as any).quickStatusList ?? "").trim();
            if (s) quickSet.add(s);
          }
        } catch {}
      }
      const quickActive = quickSet.size > 0 || hasQuickDirect;
      if (quickActive) {
        let ok = false;
        const [st, fs] = stageAndStatusNorm(l);
        if (quickSet.has("quick__experimental_agendada") || (hasQuickDirect && String((f as any).quickStatusList ?? "").includes("quick__experimental_agendada"))) {
          const flatAgendada = st === "aula_experimental_agendada" || fs === "aula_experimental_agendada";
          if (hasValidExperimentalBooking(l) || flatAgendada) ok = true;
        }
        if (quickSet.has("quick__experimental_incompleta") || (hasQuickDirect && String((f as any).quickStatusList ?? "").includes("quick__experimental_incompleta"))) {
          const ehAgendada = (() => {
            const flatAgendada =
              st === "aula_experimental_agendada" || fs === "aula_experimental_agendada";
            return hasValidExperimentalBooking(l) || flatAgendada;
          })();
          const ehMatriculadoFinal = isMatriculado(l);
          const terminalFora = new Set(["encerrado", "repescagem"]);
          const isTerminalFora = terminalFora.has(st) || terminalFora.has(fs);

          const semNome = !String(l.full_name ?? "").trim();
          const semEstadoOuCidade =
            !String(l.state ?? "").trim() || !String(l.city ?? "").trim();
          const semDiaOuHorario = (() => {
            const temQualquerData = Boolean(
              String((l as any)?.experimental_class_lead_date ?? "").trim() ||
                String((l as any)?.experimental_class_professor_date ?? "").trim() ||
                String((l as any)?.experimental_class_lead_start_at ?? "").trim() ||
                String((l as any)?.experimental_class_professor_start_at ?? "").trim() ||
                String((l as any)?.latest_past_class_meta?.date ?? "").trim(),
            );
            const temQualquerHorario = Boolean(
              String((l as any)?.experimental_class_lead_time ?? "").trim() ||
                String((l as any)?.experimental_class_professor_time ?? "").trim() ||
                String((l as any)?.latest_past_class_meta?.time ?? "").trim(),
            );
            return !ehAgendada && (!temQualquerData || !temQualquerHorario);
          })();

          if (!isTerminalFora && !ehAgendada && !ehMatriculadoFinal) {
            ok = true;
          }
          if (
            !ok &&
            !isTerminalFora &&
            !ehAgendada &&
            !ehMatriculadoFinal &&
            (semNome || semEstadoOuCidade || semDiaOuHorario)
          ) {
            ok = true;
          }
        }
        if (quickSet.has("quick__matricula_incompleta") || (hasQuickDirect && String((f as any).quickStatusList ?? "").includes("quick__matricula_incompleta"))) {
          if (isMatriculaIncompleta(l) && !isMatriculado(l)) ok = true;
        }
        if (quickSet.has("quick__matriculado") || (hasQuickDirect && String((f as any).quickStatusList ?? "").includes("quick__matriculado"))) {
          if (isMatriculado(l)) ok = true;
        }
        if (!ok) return false;
      }
      if (f.statusList.length > 0 && !f.statusList.some((sid) => statusMatches(sid, l))) return false;
      if (f.stageList.length > 0 && !f.stageList.some((sid) => statusMatches(sid, l))) return false;
      if (f.countries.length > 0 && !f.countries.includes(String(l.country ?? "").trim())) return false;
      if (f.states.length > 0 && !f.states.includes(String(l.state ?? "").trim())) return false;
      if (f.onlyWithUnread && Number(l.unread_count ?? 0) <= 0) return false;
      if (f.onlyWithPhone && !String(l.phone ?? "").trim()) return false;
      if (f.onlyWithEmail && !String(l.email ?? "").trim()) return false;
      if (f.onlyWithScheduledClass) {
        const hasBooking = Boolean(
          l.future_experimental_class_booking ??
            l.latest_experimental_class_booking ??
            l.experimental_class_booking,
        );
        if (!hasBooking) return false;
      }
      if (f.onlyWithContract) {
        const hasContract = Boolean(l.contract_status ?? l.contract_signed_at ?? l.contract_pdf_url);
        if (!hasContract) return false;
      }
      // ===== bookingLeadIds (LISTA EXATA DE IDS do botão Ver do modal programação) =====
      // Maior prioridade: se veio conjunto explícito de ids (comma-separado),
      // SÓ retorna leads cujo id ESTÁ nesse conjunto. 100% match com o que aparece no card.
      // Elimina TODOS os falsos positivos/negativos do includesProf client-side.
      const leadIds = (f as any)?.bookingLeadIds as string[] | null | undefined;
      if (leadIds && leadIds.length > 0) {
        if (!leadIds.includes(String(l.id ?? "").trim())) return false;
        // ⚠️ IMPORTANTE: se bookingLeadIds está presente, PULA (não aplica) wantsBookingFilter abaixo.
        // A lista exata de ids do modal já é suficiente e correta. Apenas queremos manter
        // os outros filtros (status/stage/country etc — que não conflitam).
      } else {
        const wantsPeriodFilter = Boolean(f.createdFrom || f.createdTo);
        if (wantsPeriodFilter) {
          const aulaDates = extractAulaDatesOnly(l);
          const periodMatches = aulaDates.some((d) => dateInRange(d, f.createdFrom, f.createdTo));
          if (!periodMatches) return false;
        }
        const wantsBookingFilter = Boolean(
          f.bookingDateFrom ||
            f.bookingDateTo ||
            (f as any)?.bookingPhone ||
            (f as any)?.bookingPhoneDigits ||
            f.bookingProfessorName,
        );
        if (wantsBookingFilter) {
          const list = getAulaProfDateList(l, f.bookingDateFrom || null, f.bookingDateTo || null);
          if (list.length === 0) return false;
          const profFilter = {
            name: String(f.bookingProfessorName ?? "").trim(),
            phone: String((f as any)?.bookingPhone ?? "").trim(),
            phoneDigitsOnly: normPhone(String((f as any)?.bookingPhone ?? (f as any)?.bookingPhoneDigits ?? "")),
          };
          const needsProf = Boolean(profFilter.name || profFilter.phone || profFilter.phoneDigitsOnly);
          const match = list.some((row) => {
            const needsDate = Boolean(f.bookingDateFrom || f.bookingDateTo);
            if (needsDate && !dateInRange(row.date, f.bookingDateFrom, f.bookingDateTo)) return false;
            if (needsProf && !includesProf(row, profFilter)) return false;
            return true;
          });
          if (!match) return false;
        }
      }
      return true;
    });
  };

  // Contagem AO VIVO do rodapé do modal de filtros (baseado em DRAFT filters, NÃO os aplicados!)
  const liveFilteredCount = useMemo<number>(() => {
    return applyFiltersToLeads(panelLeads, draftFilters).length;
  }, [panelLeads, draftFilters]);

  const filteredLeads = useMemo<AtendimentoLeadListItem[]>(() => {
    const q = searchQuery.trim().toLowerCase();
    // Força a injetar a leitura da URL DENTRO do objeto f também, além da leitura
    // interna do applyFiltersToLeads. Dupla garantia.
    const filtersWithQuickInjected: LeadFilters = { ...activeFilters };
    if (typeof window !== "undefined") {
      try {
        const qs = new URLSearchParams(window.location.search);
        const raw = qs.get("quickStatusList") ?? qs.get("quick") ?? qs.get("qs") ?? "";
        if (raw) {
          const parts = raw
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
          const ids: string[] = [];
          for (const p of parts) {
            if (!p) continue;
            if (p.startsWith("quick__")) ids.push(p);
            else ids.push(`quick__${p}`);
          }
          if (ids.length > 0) {
            (filtersWithQuickInjected as any).quickStatusList = Array.from(new Set([
              ...(Array.isArray((filtersWithQuickInjected as any).quickStatusList)
                ? ((filtersWithQuickInjected as any).quickStatusList as string[])
                : []),
              ...ids,
            ]));
          }
        }
      } catch {}
    }
    let out = applyFiltersToLeads(panelLeads, filtersWithQuickInjected);
    if (!q) return out;
    return out.filter((l) => leadMatchesSearchQuery(l, q));
  }, [panelLeads, searchQuery, activeFilters, quickUrlForceTick]);

  useEffect(() => {
    // PREVINE BUG: "excluí registro, voltou tela vazia" — se temos o lock
    // preventResetPageUntilRef (do handleDeleteSelected), NÃO resetamos
    // a página para 1 (pois handleDeleteSelected já setou safePageAfter
    // correta e queremos manter o nextId visível na tela).
    if (Date.now() < preventResetPageUntilRef.current) return;
    setLeadListPage(1);
  }, [searchQuery, activeFilters, panelLeads.length]);

  const totalLeads = filteredLeads.length;
  const totalPages = Math.max(1, Math.ceil(totalLeads / LIST_PAGE_SIZE));
  const safePage = Math.min(leadListPage, totalPages);
  const pagedStart = (safePage - 1) * LIST_PAGE_SIZE;
  const pagedEnd = pagedStart + LIST_PAGE_SIZE;
  const pagedFilteredLeads = filteredLeads.slice(pagedStart, pagedEnd);

  useEffect(() => {
    if (explicitSelectLockRef.current) {
      return;
    }
    if (Date.now() < suppressAutoSelectUntilRef.current) {
      return;
    }
    if (selectedLead && filteredLeads.findIndex((l) => l.id === selectedLead.id) === -1 && panelLeads.findIndex((l) => l.id === selectedLead.id) >= 0) {
      return;
    }
  }, [filteredLeads, selectedLead, panelLeads]);

  useEffect(() => {
    if (selectedLead) {
      setObservacoesDraft(String((selectedLead as any).internal_notes ?? "").trim());
      setActiveTab("visao_geral");
      requestAnimationFrame(() => {
        const desk = tabsScrollDesktopRef.current;
        const mob = tabsScrollMobileRef.current;
        if (desk) {
          desk.scrollLeft = 0;
          updateTabsArrowsState(desk, setDesktopTabsCanLeft, setDesktopTabsCanRight);
        }
        if (mob) {
          mob.scrollLeft = 0;
          updateTabsArrowsState(mob, setMobileTabsCanLeft, setMobileTabsCanRight);
        }
      });
    }
  }, [selectedLead?.id]);

  function updateTabsArrowsState(
    el: HTMLDivElement,
    setLeft: (v: boolean) => void,
    setRight: (v: boolean) => void,
  ) {
    const canLeft = el.scrollLeft > 2;
    const canRight = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setLeft(canLeft);
    setRight(canRight);
  }

  function scrollTabsBy(
    el: HTMLDivElement | null,
    direction: -1 | 1,
    setLeft: (v: boolean) => void,
    setRight: (v: boolean) => void,
  ) {
    if (!el) return;
    const step = Math.max(Math.round(el.clientWidth * 0.7), 160);
    el.scrollBy({ left: direction * step, behavior: "smooth" });
    window.setTimeout(() => updateTabsArrowsState(el, setLeft, setRight), 280);
  }

  function handleForbiddenResponse(res: Response) {
    if (res.status !== 401 && res.status !== 403) return false;
    window.location.replace("/login");
    return true;
  }

  const loadSummary = useCallback(async (options?: { silent?: boolean }) => {
    const silent = Boolean(options?.silent);
    const delays = [0, 350, 900];
    let lastErrorMessage: string | null = null;

    for (let attempt = 0; attempt < delays.length; attempt += 1) {
      if (delays[attempt]) {
        await new Promise((resolve) => window.setTimeout(resolve, delays[attempt]));
      }

      let res: Response;
      try {
        res = await fetch("/api/atendimento/resumo", { cache: "no-store" });
      } catch (error) {
        lastErrorMessage = "Falha ao carregar resumo.";
        continue;
      }

      if (handleForbiddenResponse(res)) return false;

      const json = await res.json().catch(() => null);
      if (json?.ok) {
        setSummary(json.summary as AtendimentoSummary);
        if (!silent) setLoadError(null);
        return;
      }
      lastErrorMessage = String(json?.error ?? "Falha ao carregar resumo.");
    }

    if (silent) return;
    const message = String(lastErrorMessage ?? "Falha ao carregar resumo.");
    setLoadError(message);
    modalToast.error(message);
  }, []);

  const loadPanelLeads = useCallback(async () => {
    const res = await fetch("/api/atendimento/leads", { cache: "no-store" });
    if (handleForbiddenResponse(res)) return;
    const json = await res.json().catch(() => null);
    if (json?.ok) {
      setPanelLeads((json.leads ?? []) as AtendimentoLeadListItem[]);
    }
  }, []);

  async function handleRefresh() {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await Promise.all([loadSummary({ silent: true }), loadPanelLeads(), loadBotExperimentalSetting()]);
      modalToast.success("Painel atualizado.");
    } finally {
      setRefreshing(false);
    }
  }

  async function handleCopyPhone(lead: AtendimentoLeadListItem) {
    const raw = String(lead.phone ?? "").replace(/\D/g, "").trim();
    if (!raw) return;
    try {
      await navigator.clipboard.writeText(raw);
      modalToast.success("Telefone copiado.");
    } catch {
      try {
        const ta = document.createElement("textarea");
        ta.value = raw;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
        modalToast.success("Telefone copiado.");
      } catch {
        modalToast.error("Falha ao copiar.");
      }
    }
  }

  async function handleCopyEnrollmentNumber(lead: AtendimentoLeadListItem) {
    const raw = String((lead as any)?.enrollment_number ?? "").trim();
    if (!raw) return;
    try {
      await navigator.clipboard.writeText(raw);
      modalToast.success("Número de matrícula copiado.");
    } catch {
      try {
        const ta = document.createElement("textarea");
        ta.value = raw;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
        modalToast.success("Número de matrícula copiado.");
      } catch {
        modalToast.error("Falha ao copiar matrícula.");
      }
    }
  }

  async function loadBotExperimentalSetting() {
    try {
      const res = await fetch("/api/atendimento/settings/experimental-class-bot", { cache: "no-store" });
      if (handleForbiddenResponse(res)) return;
      const json = await res.json().catch(() => null);
      if (json?.ok) {
        setBotExperimentalDisabled(Boolean((json as any).experimental_class_bot_disabled));
      }
    } catch {
      /* noop */
    }
  }

  function syncExperimentalGroupSettingsFromPayload(json: any) {
    const settings = (json?.settings ?? null) as ExperimentalGroupSettingsPayload | null;
    const availability = normalizeExperimentalAvailabilityPayload(json?.availability ?? null);
    const availabilityByProfessor = normalizeExperimentalAvailabilityByProfessorPayload(
      json?.availability_by_professor ?? null,
    );
    const pairUsageRaw = (json?.pair_usage ?? null) as ExperimentalGroupPairUsagePayload | null;
    const pairActivityRaw =
      (json?.pair_activity ?? null) as ExperimentalGroupPairActivityPayload | null;
    setExperimentalGroupSettings(settings);
    setExperimentalGroupAvailability(availability);
    setExperimentalGroupAvailabilityByProfessor(availabilityByProfessor);
    setExperimentalGroupPairUsage(
      pairUsageRaw && typeof pairUsageRaw === "object" ? pairUsageRaw : {},
    );
    setExperimentalGroupPairActivity(
      pairActivityRaw && typeof pairActivityRaw === "object" ? pairActivityRaw : {},
    );
    const lessonLinkDraftsByPairId = Object.fromEntries(
      Object.entries(pairActivityRaw && typeof pairActivityRaw === "object" ? pairActivityRaw : {}).map(
        ([pairId, value]) => [
          pairId,
          String((value as any)?.latest_experimental_class?.lesson_link ?? "").trim(),
        ],
      ),
    ) as Record<string, string>;
    setExperimentalGroupLessonLinkDraftByPairId(lessonLinkDraftsByPairId);
    setExperimentalGroupWeekdayOptions(
      Array.isArray(json?.weekday_options) ? (json.weekday_options as Array<{ value: string; label: string }>) : [],
    );
    const rawSlots = Array.isArray(settings?.slots) ? settings!.slots : [];
    const normalizedSlots: ExperimentalGroupFormSlot[] = rawSlots.map((slot, index) => ({
      enabled: Boolean(slot?.enabled),
      weekday: String(slot?.weekday ?? "").trim(),
      professorDate: String(slot?.professor_date ?? "").trim().slice(0, 10),
      professor_time: String(slot?.professor_time ?? "").trim(),
      professorName: String(slot?.professor_name ?? "").trim(),
      professorPhone: String(slot?.professor_phone ?? "").trim(),
      pairName: String(slot?.pair_name ?? "").trim(),
      pairCategory:
        String(slot?.pair_category ?? "").trim().toLowerCase() === "recorrente"
          ? "recorrente"
          : "experimental",
      slotType:
        String(slot?.slot_type ?? "").trim().toLowerCase() === "recorrente"
          ? "recorrente"
          : "experimental",
      pairId:
        String(slot?.pair_id ?? "").trim() || `pair-${Math.floor(index / 2) + 1}`,
    }));
    experimentalGroupSettingsLastSavedSnapshotRef.current = JSON.stringify(
      normalizedSlots.map((slot) => ({
        enabled: Boolean(slot.enabled),
        weekday: String(slot.weekday ?? "").trim(),
        professor_date: String(slot.professorDate ?? "").trim().slice(0, 10),
        professor_time: String(slot.professor_time ?? "").trim(),
        professor_name: String(slot.professorName ?? "").trim(),
        professor_phone: String(slot.professorPhone ?? "").trim(),
        pair_name: String(slot.pairName ?? "").trim(),
        pair_category: String(slot.pairCategory ?? "").trim().toLowerCase() === "recorrente"
          ? "recorrente"
          : "experimental",
        slot_type: slot.slotType,
        pair_id: String(slot.pairId ?? "").trim(),
      })),
    );
    setExperimentalGroupFormSlots(normalizedSlots);
    const previousSelectedDateIdByPairId = new Map<string, string>(
      Object.entries(experimentalGroupFormDateIdsByPairId).map(([pairId, selectedDateId]) => [
        String(pairId ?? "").trim(),
        String(selectedDateId ?? "").trim(),
      ]),
    );
    const pairUsageSafe =
      pairUsageRaw && typeof pairUsageRaw === "object" ? pairUsageRaw : {};
    const nextSelectedDateIdsByPairId: Record<string, string> = {};
    normalizedSlots.forEach((slot) => {
      if (slot.slotType !== "experimental") return;
      const pairId = String(slot.pairId ?? "").trim();
      if (!pairId) return;
      const pairHasExperimentalMembers = Boolean(pairUsageSafe?.[pairId]?.has_experimental_members);
      const assignedProfessorDate = pairHasExperimentalMembers
        ? String(
            (pairActivityRaw as any)?.[pairId]?.latest_experimental_class?.professor_date ?? "",
          ).trim()
        : "";
      const pairAvailability =
        availabilityByProfessor[String(slot.professorPhone ?? "").trim()] ?? availability;
      const assignedProfessorDateId = resolveExperimentalAvailabilityDateIdByProfessorDate(
        pairAvailability,
        assignedProfessorDate,
      );
      if (pairHasExperimentalMembers && assignedProfessorDateId) {
        nextSelectedDateIdsByPairId[pairId] = assignedProfessorDateId;
        return;
      }
      const savedProfessorDateId = resolveExperimentalAvailabilityDateIdByProfessorDate(
        pairAvailability,
        slot.professorDate,
      );
      if (savedProfessorDateId) {
        nextSelectedDateIdsByPairId[pairId] = savedProfessorDateId;
        return;
      }
      const preservedDateId = previousSelectedDateIdByPairId.get(pairId) ?? "";
      if (preservedDateId) {
        const preservedSlots = getExperimentalAvailabilitySlotsForDate(
          pairAvailability,
          preservedDateId,
        );
        const preservedWeekday = getExperimentalAvailabilityWeekdayForDate(
          pairAvailability,
          preservedDateId,
        );
        const matchesWeekday =
          !String(slot.weekday ?? "").trim() || preservedWeekday === String(slot.weekday ?? "").trim();
        const matchesTime =
          !String(slot.professor_time ?? "").trim() ||
          preservedSlots.some(
            (timeOption) => timeOption.professorTime === String(slot.professor_time ?? "").trim(),
          );
        if (matchesWeekday && matchesTime && preservedSlots.length > 0) {
          nextSelectedDateIdsByPairId[pairId] = preservedDateId;
          return;
        }
      }
      nextSelectedDateIdsByPairId[pairId] =
        (slot.slotType === "experimental" && assignedProfessorDate) ||
        resolveExperimentalAvailabilityDateIdForGroupSlot(pairAvailability, slot);
    });
    setExperimentalGroupFormDateIdsByPairId(nextSelectedDateIdsByPairId);
  }

  async function loadExperimentalGroupSettings(silent = false) {
    setExperimentalGroupSettingsLoading(true);
    try {
      const res = await fetch("/api/atendimento/settings/experimental-group-classes", {
        cache: "no-store",
      });
      if (handleForbiddenResponse(res)) return;
      const json = await res.json().catch(() => null);
      if (!json?.ok) {
        if (!silent) {
          modalToast.error(
            normalizeExperimentalGroupErrorMessage(
              json?.error,
              "Falha ao carregar configurações de turma.",
            ),
          );
        }
        return;
      }
      syncExperimentalGroupSettingsFromPayload(json);
    } catch (error: any) {
      if (!silent) {
        modalToast.error(
          normalizeExperimentalGroupErrorMessage(
            error?.message,
            "Falha ao carregar configurações de turma.",
          ),
        );
      }
    } finally {
      setExperimentalGroupSettingsLoading(false);
    }
  }

  async function handleOpenExperimentalGroupSettings() {
    setExperimentalGroupSettingsOpen(true);
    await loadExperimentalGroupSettings(false);
  }

  async function loadLeadForExperimentalGroupAction(
    leadId: string,
    options?: { forceRefresh?: boolean },
  ): Promise<AtendimentoLeadListItem | null> {
    const normalizedLeadId = String(leadId ?? "").trim();
    if (!normalizedLeadId) return null;
    const cachedLead = panelLeads.find((lead) => lead.id === normalizedLeadId) ?? null;
    if (cachedLead && !options?.forceRefresh) return cachedLead;
    try {
      const res = await fetch(`/api/atendimento/leads/${encodeURIComponent(normalizedLeadId)}?skipEvents=1`, {
        cache: "no-store",
      });
      if (!res.ok) return cachedLead;
      const payload = (await res.json().catch(() => null)) as
        | { ok?: boolean; lead?: Record<string, unknown> | null }
        | null;
      if (!payload?.ok || !payload.lead?.id) return cachedLead;
      return payload.lead as AtendimentoLeadListItem;
    } catch {
      return cachedLead;
    }
  }

  async function handleCompleteExperimentalGroupPair(pairId: string) {
    if (experimentalGroupCompletingPairId) return;
    const normalizedPairId = String(pairId ?? "").trim();
    if (!normalizedPairId) return;
    const pair = experimentalGroupFormPairs.find((item) => item.pairId === normalizedPairId) ?? null;
    if (!pair || pair.members.length === 0) {
      modalToast.warning("A turma precisa ter pelo menos um registro atribuído.");
      return;
    }
    const latestExperimentalClass = pair.latestExperimentalClass;
    const groupClassId = String(latestExperimentalClass?.group_class_id ?? "").trim();
    if (!groupClassId) {
      modalToast.warning("A turma precisa ter uma aula experimental criada antes do Check.");
      return;
    }
    setExperimentalGroupActionMenuPairId("");
    setExperimentalGroupCompletingPairId(normalizedPairId);
    try {
      const completeRes = await fetch("/api/atendimento/experimental-group-classes/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          group_class_id: groupClassId,
        }),
      });
      const completePayload = (await completeRes.json().catch(() => null)) as
        | { ok?: boolean; error?: string; attendance_checked_at?: string | null }
        | null;
      if (!completeRes.ok || !completePayload?.ok) {
        modalToast.error(
          normalizeExperimentalGroupErrorMessage(
            completePayload?.error,
            "Nao foi possível concluir a aula experimental da turma.",
          ),
        );
        return;
      }
      const checkedAtIso =
        String(completePayload?.attendance_checked_at ?? "").trim() || new Date().toISOString();
      setExperimentalGroupPairActivity((current) => {
        const currentEntry = current[normalizedPairId];
        const currentClass = currentEntry?.latest_experimental_class;
        if (!currentClass) return current;
        return {
          ...current,
          [normalizedPairId]: {
            ...currentEntry,
            latest_experimental_class: {
              ...currentClass,
              status: "completed",
              attendance_status: "attended",
              attendance_checked_at: checkedAtIso,
            },
          },
        };
      });

      let successCount = 0;
      let failedCount = 0;
      let firstFailureMessage = "";
      for (const member of pair.members) {
        const lead = await loadLeadForExperimentalGroupAction(member.lead_id, { forceRefresh: true });
        if (!lead) {
          failedCount += 1;
          if (!firstFailureMessage) {
            firstFailureMessage = "Nao foi possível carregar um dos registros da turma.";
          }
          continue;
        }
        const leadForSend = {
          ...lead,
          full_name:
            String(lead.full_name ?? "").trim() ||
            String(member.full_name ?? "").trim() ||
            lead.full_name,
          phone:
            String(lead.phone ?? "").trim() ||
            String(member.phone ?? "").trim() ||
            lead.phone,
        } as AtendimentoLeadListItem;
        const result = await handleSendExperimentalPostAttendanceMessage(leadForSend, {
          silent: true,
          skipAttendanceRequirement: true,
        });
        if (result.ok) {
          successCount += 1;
        } else {
          failedCount += 1;
          if (!firstFailureMessage) {
            firstFailureMessage = String(result.error ?? "").trim();
          }
        }
      }
      await Promise.all([
        loadExperimentalGroupSettings(true),
        loadPanelLeads(),
        loadSummary({ silent: true }),
      ]);
      if (successCount > 0 && failedCount === 0) {
        modalToast.success(
          `Mensagem de matrícula enviada para ${successCount} registro(s) da turma.`,
        );
        return;
      }
      if (successCount > 0) {
        modalToast.warning(
          [
            `Envio parcial: ${successCount} mensagem(ns) enviada(s) e ${failedCount} falha(s).`,
            firstFailureMessage ? `Motivo principal: ${firstFailureMessage}` : "",
          ]
            .filter(Boolean)
            .join(" "),
        );
        return;
      }
      modalToast.error(
        firstFailureMessage || "Não foi possível enviar a mensagem de matrícula para a turma.",
      );
    } catch (error: any) {
      modalToast.error(
        normalizeExperimentalGroupErrorMessage(
          error?.message,
          "Falha ao enviar a mensagem de matrícula da turma.",
        ),
      );
    } finally {
      setExperimentalGroupCompletingPairId("");
    }
  }

  async function handleSaveExperimentalGroupLessonLink(
    pairId: string,
    groupClassId: string,
    options?: { silent?: boolean },
  ): Promise<boolean> {
    const normalizedPairId = String(pairId ?? "").trim();
    const normalizedGroupClassId = String(groupClassId ?? "").trim();
    if (!normalizedPairId || !normalizedGroupClassId) return false;
    if (experimentalGroupLessonLinkSavingPairId) return false;

    const saved =
      String(
        experimentalGroupPairActivity[normalizedPairId]?.latest_experimental_class?.lesson_link ?? "",
      ).trim() || "";
    const draft =
      String(experimentalGroupLessonLinkDraftByPairId[normalizedPairId] ?? "").trim() || "";

    if (!draft && !saved) {
      if (!options?.silent) {
        modalToast.warning("Informe o link da aula da turma antes de salvar.");
      }
      return false;
    }
    if (draft === saved) {
      if (!options?.silent) {
        modalToast.info("Nenhuma alteração no link da turma.");
      }
      return false;
    }

    setExperimentalGroupLessonLinkSavingPairId(normalizedPairId);
    try {
      const res = await fetch("/api/atendimento/experimental-group-classes/lesson-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          group_class_id: normalizedGroupClassId,
          lesson_link: draft || null,
        }),
      });
      if (handleForbiddenResponse(res)) return false;
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) {
        modalToast.error(
          normalizeExperimentalGroupErrorMessage(
            json?.error,
            "Falha ao salvar o link da turma experimental.",
          ),
        );
        return false;
      }
      await Promise.all([
        loadExperimentalGroupSettings(true),
        loadPanelLeads(),
        loadSummary({ silent: true }),
      ]);
      if (!options?.silent) {
        modalToast.success(draft ? "Link da turma salvo." : "Link da turma removido.");
      }
      return true;
    } catch (error: any) {
      modalToast.error(
        normalizeExperimentalGroupErrorMessage(
          error?.message,
          "Falha ao salvar o link da turma experimental.",
        ),
      );
      return false;
    } finally {
      setExperimentalGroupLessonLinkSavingPairId("");
    }
  }

  async function handleConfirmExperimentalGroupPair(
    pairId: string,
    groupClassId: string,
    options?: { silent?: boolean; autoLockKey?: string | null },
  ): Promise<boolean> {
    const normalizedPairId = String(pairId ?? "").trim();
    const normalizedGroupClassId = String(groupClassId ?? "").trim();
    if (!normalizedPairId || !normalizedGroupClassId || experimentalGroupConfirmingPairId) {
      return false;
    }

    const lessonLink =
      String(experimentalGroupLessonLinkDraftByPairId[normalizedPairId] ?? "").trim() ||
      String(
        experimentalGroupPairActivity[normalizedPairId]?.latest_experimental_class?.lesson_link ?? "",
      ).trim() ||
      null;
    if (!lessonLink) {
      if (options?.autoLockKey) {
        experimentalGroupAutoConfirmLockRef.current.delete(normalizedPairId);
      }
      if (!options?.silent) {
        modalToast.warning("Adicione o link da aula na turma antes de confirmar.");
      }
      return false;
    }

    setExperimentalGroupConfirmingPairId(normalizedPairId);
    try {
      const res = await fetch("/api/atendimento/experimental-group-classes/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          group_class_id: normalizedGroupClassId,
          lesson_link: lessonLink,
        }),
      });
      if (handleForbiddenResponse(res)) return false;
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) {
        if (options?.autoLockKey) {
          experimentalGroupAutoConfirmLockRef.current.delete(normalizedPairId);
        }
        if (!options?.silent) {
          modalToast.error(
            normalizeExperimentalGroupErrorMessage(json?.error, "Falha ao confirmar a turma."),
          );
        }
        return false;
      }
      await Promise.all([
        loadExperimentalGroupSettings(true),
        loadPanelLeads(),
        loadSummary({ silent: true }),
      ]);
      if (!options?.silent) {
        modalToast.success("Turma confirmada.");
      }
      return true;
    } catch (error: any) {
      if (options?.autoLockKey) {
        experimentalGroupAutoConfirmLockRef.current.delete(normalizedPairId);
      }
      if (!options?.silent) {
        modalToast.error(
          normalizeExperimentalGroupErrorMessage(error?.message, "Falha ao confirmar a turma."),
        );
      }
      return false;
    } finally {
      setExperimentalGroupConfirmingPairId("");
    }
  }

  async function handleSendStudentNotificationExperimentalGroup(
    pairId: string,
    groupClassId: string,
  ) {
    const normalizedPairId = String(pairId ?? "").trim();
    const normalizedGroupClassId = String(groupClassId ?? "").trim();
    if (
      !normalizedPairId ||
      !normalizedGroupClassId ||
      experimentalGroupSendingNotificationPairId ||
      experimentalGroupConfirmingPairId
    ) {
      return;
    }

    const lessonLink = String(
      experimentalGroupPairActivity[normalizedPairId]?.latest_experimental_class?.lesson_link ?? "",
    ).trim();
    if (!lessonLink) {
      modalToast.warning("Salve o link da aula na turma antes de disparar agora.");
      return;
    }

    const pair = experimentalGroupFormPairs.find((item) => item.pairId === normalizedPairId) ?? null;
    if (!pair || pair.members.length === 0) {
      modalToast.warning("A turma precisa ter pelo menos um registro atribuído.");
      return;
    }

    setExperimentalGroupActionMenuPairId("");
    const confirmed = await handleConfirmExperimentalGroupPair(normalizedPairId, normalizedGroupClassId, {
      silent: true,
    });
    if (!confirmed) return;

    setExperimentalGroupSendingNotificationPairId(normalizedPairId);
    try {
      const res = await fetch("/api/atendimento/experimental-group-classes/send-student-notification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          group_class_id: normalizedGroupClassId,
          lesson_link: lessonLink,
        }),
      });
      if (handleForbiddenResponse(res)) return;
      const json = (await res.json().catch(() => null)) as
        | {
            ok?: boolean;
            error?: string;
            student_sent_count?: number;
            student_failed_count?: number;
            attendant_notification_sent?: boolean;
            registered_attendant_notification_sent?: boolean;
          }
        | null;
      if (!res.ok || !json?.ok) {
        modalToast.error(
          normalizeExperimentalGroupErrorMessage(
            json?.error,
            "Falha ao disparar as notificações da turma.",
          ),
        );
        return;
      }
      await Promise.all([
        loadExperimentalGroupSettings(true),
        loadPanelLeads(),
        loadSummary({ silent: true }),
      ]);
      const studentSentCount = Math.max(0, Number(json?.student_sent_count ?? 0));
      const studentFailedCount = Math.max(0, Number(json?.student_failed_count ?? 0));
      const professorSent = Boolean(json?.attendant_notification_sent);
      const registeredAttendantSent = Boolean(json?.registered_attendant_notification_sent);
      if (studentFailedCount === 0 && professorSent) {
        modalToast.success(
          `Disparo concluído para ${studentSentCount} registro(s) da turma.`,
        );
        return;
      }
      modalToast.warning(
        [
          `Envio parcial da turma: ${studentSentCount} aluno(s) notificado(s)`,
          `${studentFailedCount} falha(s)`,
          professorSent ? "professor avisado" : "professor com falha",
          registeredAttendantSent ? "atendente cadastrado avisado" : "atendente cadastrado com falha",
        ].join(" | "),
      );
    } catch (error: any) {
      modalToast.error(
        normalizeExperimentalGroupErrorMessage(
          error?.message,
          "Falha ao disparar as notificações da turma.",
        ),
      );
    } finally {
      setExperimentalGroupSendingNotificationPairId("");
    }
  }

  function serializeExperimentalGroupFormSlots(slots: ExperimentalGroupFormSlot[]): string {
    return JSON.stringify(
      slots.map((slot) => ({
        enabled: Boolean(slot.enabled),
        weekday: String(slot.weekday ?? "").trim(),
        professor_date: String(slot.professorDate ?? "").trim().slice(0, 10),
        professor_time: String(slot.professor_time ?? "").trim(),
        professor_name: String(slot.professorName ?? "").trim(),
        professor_phone: String(slot.professorPhone ?? "").trim(),
        pair_name: String(slot.pairName ?? "").trim(),
        pair_category:
          String(slot.pairCategory ?? "").trim().toLowerCase() === "recorrente"
            ? "recorrente"
            : "experimental",
        slot_type: slot.slotType,
        pair_id: String(slot.pairId ?? "").trim(),
      })),
    );
  }

  function hasPendingExperimentalGroupSettingsChanges(
    slots: ExperimentalGroupFormSlot[] = experimentalGroupFormSlots,
  ): boolean {
    return (
      serializeExperimentalGroupFormSlots(slots) !==
      experimentalGroupSettingsLastSavedSnapshotRef.current
    );
  }

  const experimentalGroupSettingsHasPendingChanges = useMemo<boolean>(() => {
    return hasPendingExperimentalGroupSettingsChanges(experimentalGroupFormSlots);
  }, [experimentalGroupFormSlots]);

  function hasPendingExperimentalGroupLessonLinkChange(pairId: string): boolean {
    const normalizedPairId = String(pairId ?? "").trim();
    if (!normalizedPairId) return false;
    const saved =
      String(
        experimentalGroupPairActivity[normalizedPairId]?.latest_experimental_class?.lesson_link ?? "",
      ).trim() || "";
    const draft =
      String(experimentalGroupLessonLinkDraftByPairId[normalizedPairId] ?? "").trim() || "";
    if (!draft && !saved) return false;
    return draft !== saved;
  }

  function getSavedExperimentalGroupPairName(pairId: string): string {
    const normalizedPairId = String(pairId ?? "").trim();
    if (!normalizedPairId) return "";
    try {
      const savedSlots = JSON.parse(
        experimentalGroupSettingsLastSavedSnapshotRef.current || "[]",
      ) as Array<Record<string, unknown>>;
      const matchingSlot =
        savedSlots.find(
          (slot) =>
            String(slot?.pair_id ?? "").trim() === normalizedPairId &&
            String(slot?.slot_type ?? "").trim().toLowerCase() === "experimental",
        ) ??
        savedSlots.find(
          (slot) => String(slot?.pair_id ?? "").trim() === normalizedPairId,
        ) ??
        null;
      return String(matchingSlot?.pair_name ?? "").trim();
    } catch {
      return "";
    }
  }

  function hasPendingExperimentalGroupPairNameChange(pairId: string): boolean {
    const normalizedPairId = String(pairId ?? "").trim();
    if (!normalizedPairId) return false;
    const currentSlot =
      experimentalGroupFormSlots.find(
        (slot) =>
          String(slot.pairId ?? "").trim() === normalizedPairId &&
          slot.slotType === "experimental",
      ) ??
      experimentalGroupFormSlots.find(
        (slot) => String(slot.pairId ?? "").trim() === normalizedPairId,
      ) ??
      null;
    if (!currentSlot) return false;
    return String(currentSlot.pairName ?? "").trim() !== getSavedExperimentalGroupPairName(normalizedPairId);
  }

  function resolveExperimentalGroupNextPairNumber(
    slots: ExperimentalGroupFormSlot[] = experimentalGroupFormSlots,
  ): number {
    const highestPairNumber = slots.reduce((highest, slot, index) => {
      const rawPairId =
        String(slot.pairId ?? "").trim() || `pair-${Math.floor(index / 2) + 1}`;
      const pairNumber = Number(rawPairId.match(/(\d+)/)?.[1] ?? Number.NaN);
      return Number.isFinite(pairNumber) ? Math.max(highest, pairNumber) : highest;
    }, 0);
    return highestPairNumber + 1;
  }

  async function handleRequestCloseExperimentalGroupSettings() {
    setExperimentalGroupCreateTypeModalOpen(false);
    setExperimentalGroupCreatePairNumber(null);
    setExperimentalGroupSettingsOpen(false);
  }

  useEffect(() => {
    return () => {
      experimentalGroupAutoConfirmLockRef.current.clear();
    };
  }, []);

  useEffect(() => {
    return;
  }, [
    experimentalGroupFormSlots,
    experimentalGroupSettingsLoading,
    experimentalGroupSettingsOpen,
  ]);

  useEffect(() => {
    for (const pair of experimentalGroupFormPairs) {
      const latestExperimentalClass = pair.latestExperimentalClass;
      const latestExperimentalStatus = String(latestExperimentalClass?.status ?? "").trim().toLowerCase();
      const latestExperimentalAttendanceStatus = String(
        latestExperimentalClass?.attendance_status ?? "",
      )
        .trim()
        .toLowerCase();
      const latestExperimentalCompleted =
        latestExperimentalStatus === "completed" ||
        latestExperimentalAttendanceStatus === "attended" ||
        Boolean(latestExperimentalClass?.attendance_checked_at);
      const canAutoConfirm =
        pair.experimentalSlot.slotType === "experimental" &&
        pair.hasAssignedMembers &&
        Boolean(latestExperimentalClass?.group_class_id) &&
        !latestExperimentalCompleted &&
        latestExperimentalStatus !== "confirmed";
      const effectiveLessonLink =
        String(experimentalGroupLessonLinkDraftByPairId[pair.pairId] ?? "").trim() ||
        String(latestExperimentalClass?.lesson_link ?? "").trim();
      if (
        !canAutoConfirm ||
        !effectiveLessonLink ||
        experimentalGroupLessonLinkSavingPairId === pair.pairId ||
        experimentalGroupConfirmingPairId === pair.pairId
      ) {
        experimentalGroupAutoConfirmLockRef.current.delete(pair.pairId);
        continue;
      }
      const autoLockKey = `${String(latestExperimentalClass?.group_class_id ?? "").trim()}::${effectiveLessonLink}`;
      if (experimentalGroupAutoConfirmLockRef.current.get(pair.pairId) === autoLockKey) {
        continue;
      }
      experimentalGroupAutoConfirmLockRef.current.set(pair.pairId, autoLockKey);
      void handleConfirmExperimentalGroupPair(
        pair.pairId,
        String(latestExperimentalClass?.group_class_id ?? "").trim(),
        { silent: true, autoLockKey },
      );
    }
  }, [
    experimentalGroupConfirmingPairId,
    experimentalGroupFormPairs,
    experimentalGroupLessonLinkDraftByPairId,
    experimentalGroupLessonLinkSavingPairId,
  ]);

  async function handleSaveExperimentalGroupSettings(options?: {
    silent?: boolean;
    slots?: ExperimentalGroupFormSlot[];
    successMessage?: string;
  }): Promise<boolean> {
    if (experimentalGroupSettingsSaving) return false;
    const slots = Array.isArray(options?.slots) ? options!.slots : experimentalGroupFormSlots;
    const enabledSlots = slots.filter(
      (slot) => slot.slotType === "experimental" && slot.enabled,
    );
    const configuredEnabledSlots = enabledSlots.filter(
      (slot) => String(slot.weekday ?? "").trim() && String(slot.professor_time ?? "").trim(),
    );
    const activeCombinations = configuredEnabledSlots.map(
      (slot) => `${slot.weekday}-${slot.professor_time}`,
    );
    if (new Set(activeCombinations).size !== activeCombinations.length) {
      if (!options?.silent) {
        modalToast.warning("Nao repita a mesma combinacao de dia e horario entre as turmas.");
      }
      return false;
    }
    setExperimentalGroupSettingsSaving(true);
    try {
      const res = await fetch("/api/atendimento/settings/experimental-group-classes", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slots: slots.map((slot) => ({
            enabled: slot.enabled,
            weekday: slot.weekday || null,
            professor_date: slot.professorDate || null,
            professor_time: slot.professor_time || null,
            professor_name: slot.professorName || null,
            professor_phone: slot.professorPhone || null,
            pair_name: String(slot.pairName ?? "").trim() || null,
            pair_category:
              String(slot.pairCategory ?? "").trim().toLowerCase() === "recorrente"
                ? "recorrente"
                : "experimental",
            slot_type: slot.slotType,
            pair_id: slot.pairId,
          })),
        }),
      });
      if (handleForbiddenResponse(res)) return false;
      const json = await res.json().catch(() => null);
      if (!json?.ok) {
        modalToast.error(
          normalizeExperimentalGroupErrorMessage(
            json?.error,
            "Falha ao salvar configuração das turmas.",
          ),
        );
        return false;
      }
      syncExperimentalGroupSettingsFromPayload(json);
      if (!options?.silent) {
        modalToast.success(
          String(options?.successMessage ?? "").trim() ||
            "Configuração das aulas experimentais em grupo salva.",
        );
      }
      void loadPanelLeads();
      return true;
    } catch (error: any) {
      modalToast.error(
        normalizeExperimentalGroupErrorMessage(
          error?.message,
          "Falha ao salvar configuração das turmas.",
        ),
      );
      return false;
    } finally {
      setExperimentalGroupSettingsSaving(false);
    }
  }

  function updateExperimentalGroupFormSlot(
    index: number,
    patch: Partial<ExperimentalGroupFormSlot>,
    options?: { syncPair?: boolean },
  ) {
    setExperimentalGroupFormSlots((prev) =>
      prev.map((slot, slotIndex) => {
        const shouldUpdateSelf = slotIndex === index;
        const shouldUpdatePair =
          Boolean(options?.syncPair) &&
          slotIndex !== index &&
          slot.pairId === prev[index]?.pairId;
        return shouldUpdateSelf || shouldUpdatePair
          ? {
              ...slot,
              ...patch,
            }
          : slot;
      }),
    );
  }

  function updateExperimentalGroupFormDateSelection(index: number, dateId: string) {
    const normalizedDateId = String(dateId ?? "").trim();
    const pairProfessorPhone = String(experimentalGroupFormSlots[index]?.professorPhone ?? "").trim();
    const pairAvailability =
      experimentalGroupAvailabilityByProfessor[pairProfessorPhone] ?? experimentalGroupAvailability;
    const selectedDateOption = Array.isArray(pairAvailability?.dates)
      ? pairAvailability!.dates.find((dateOption) => String(dateOption?.id ?? "").trim() === normalizedDateId)
      : null;
    const selectedSlots = getExperimentalAvailabilitySlotsForDate(
      pairAvailability,
      normalizedDateId,
    );
    const weekday = getExperimentalAvailabilityWeekdayForDate(
      pairAvailability,
      normalizedDateId,
    );
    const targetPairId = String(experimentalGroupFormSlots[index]?.pairId ?? "").trim();
    const selectedProfessorDate =
      String(selectedDateOption?.professorDate ?? "").trim().slice(0, 10) ||
      String(selectedSlots[0]?.professorDate ?? "").trim().slice(0, 10);
    if (targetPairId) {
      setExperimentalGroupFormDateIdsByPairId((prev) => ({
        ...prev,
        [targetPairId]: normalizedDateId,
      }));
    }
    setExperimentalGroupFormSlots((prev) =>
      prev.map((slot, slotIndex) => {
        if (slotIndex !== index && slot.pairId !== targetPairId) return slot;
        const hasCurrentTime = selectedSlots.some(
          (timeOption) => timeOption.professorTime === slot.professor_time,
        );
        return {
          ...slot,
          weekday,
          professorDate: selectedProfessorDate,
          professor_time: hasCurrentTime ? slot.professor_time : "",
        };
      }),
    );
  }

  function handleOpenExperimentalGroupPairs() {
    if (experimentalGroupSettingsSaving || experimentalGroupSettingsLoading) return;
    setExperimentalGroupCreatePairNumber(resolveExperimentalGroupNextPairNumber());
    setExperimentalGroupCreateTypeModalOpen(true);
  }

  async function handleCreateExperimentalGroupPair(
    pairCategory: ExperimentalGroupPairCategory,
  ) {
    if (experimentalGroupSettingsSaving || experimentalGroupSettingsLoading) return;
    const nextPairNumber =
      experimentalGroupCreatePairNumber ?? resolveExperimentalGroupNextPairNumber();
    const nextSlots = [
      ...experimentalGroupFormSlots,
      ...buildExperimentalGroupFormPair(nextPairNumber, pairCategory),
    ];
    const saved = await handleSaveExperimentalGroupSettings({
      silent: true,
      slots: nextSlots,
    });
    if (!saved) return;
    setExperimentalGroupCreateTypeModalOpen(false);
    setExperimentalGroupCreatePairNumber(null);
    modalToast.success("Turma criada.");
  }

  async function handleRemoveExperimentalGroupPair(pairId: string) {
    const normalizedPairId = String(pairId ?? "").trim();
    if (!normalizedPairId) return;
    setExperimentalGroupActionMenuPairId("");
    if (experimentalGroupPairUsage[normalizedPairId]?.has_assigned_members) {
      modalToast.warning("Nao e possivel excluir uma turma que possui registros atribuidos.");
      return;
    }
    const pair = experimentalGroupFormPairs.find((item) => item.pairId === normalizedPairId) ?? null;
    const confirmed = await modalToast.confirm(
      `Deseja realmente excluir a turma ${pair?.pairNumber ?? "selecionada"}? Essa alteração será salva agora.`,
      {
        title: "Excluir turma",
        confirmText: "Excluir",
        cancelText: "Cancelar",
      },
    );
    if (!confirmed) return;

    const nextSlots = experimentalGroupFormSlots.filter(
      (slot) => String(slot.pairId ?? "").trim() !== normalizedPairId,
    );
    const saved = await handleSaveExperimentalGroupSettings({
      silent: false,
      slots: nextSlots,
    });
    if (!saved) return;
    modalToast.success(`Turma ${pair?.pairNumber ?? ""} excluida.`.trim());
  }

  async function handleToggleExperimentalGroupPairEnabled(pairId: string) {
    const normalizedPairId = String(pairId ?? "").trim();
    if (
      !normalizedPairId ||
      experimentalGroupSettingsSaving ||
      experimentalGroupSettingsLoading ||
      experimentalGroupTogglingPairId
    ) {
      return;
    }
    setExperimentalGroupActionMenuPairId("");
    const pair = experimentalGroupFormPairs.find((item) => item.pairId === normalizedPairId) ?? null;
    if (!pair) return;
    const nextEnabled = !Boolean(pair.experimentalSlot.enabled);
    const previousSlots = experimentalGroupFormSlots;
    const nextSlots = previousSlots.map((slot) =>
      String(slot.pairId ?? "").trim() === normalizedPairId
        ? {
            ...slot,
            enabled: nextEnabled,
          }
        : slot,
    );
    flushSync(() => {
      setExperimentalGroupTogglingPairId(normalizedPairId);
      setExperimentalGroupFormSlots(nextSlots);
    });
    const saved = await handleSaveExperimentalGroupSettings({
      silent: true,
      slots: nextSlots,
    });
    if (!saved) {
      flushSync(() => {
        setExperimentalGroupFormSlots(previousSlots);
        setExperimentalGroupTogglingPairId("");
      });
      return;
    }
    flushSync(() => {
      setExperimentalGroupTogglingPairId("");
    });
    modalToast.success(nextEnabled ? "Turma ativada." : "Turma desativada.");
  }

  async function loadExperimentalGroupLeadData(lead: AtendimentoLeadListItem) {
    setExperimentalGroupLoading(true);
    setExperimentalGroupLeadSlotType(null);
    try {
      const res = await fetch(
        `/api/atendimento/leads/${encodeURIComponent(lead.id)}/experimental-group-classes`,
        { cache: "no-store" },
      );
      if (handleForbiddenResponse(res)) return;
      const json = await res.json().catch(() => null);
      if (!json?.ok) {
        modalToast.error(
          normalizeExperimentalGroupErrorMessage(
            json?.error,
            "Falha ao carregar turmas disponíveis.",
          ),
        );
        return null;
      }
      setExperimentalGroupLeadSlotType(
        String(json?.lead_slot_type ?? "").trim().toLowerCase() === "recorrente"
          ? "recorrente"
          : "experimental",
      );
      const resolvedLeadSlotType =
        String(json?.lead_slot_type ?? "").trim().toLowerCase() === "recorrente"
          ? "recorrente"
          : "experimental";
      const slots = Array.isArray(json?.slots) ? (json.slots as ExperimentalGroupSlotPayload[]) : [];
      setExperimentalGroupCanOpenModal(Boolean(json?.can_open_modal));
      setExperimentalGroupSlots(slots);
      const firstAssigned =
        resolveAssignedExperimentalGroupSlot({
          slots,
          lead,
          leadSlotType: resolvedLeadSlotType,
        }) ?? null;
      const firstAssignedDate =
        firstAssigned?.is_current_lead_assigned
          ? String(firstAssigned.lead_date ?? firstAssigned.professor_date ?? "").trim() || null
          : null;
      setExperimentalGroupSelectedPairId(
        firstAssigned ? String(firstAssigned.pair_id ?? "").trim() || null : null,
      );
      setExperimentalGroupSelectedDateId(firstAssignedDate);
      setExperimentalGroupSelectedSlotId(
        firstAssigned?.is_current_lead_assigned ? String(firstAssigned.id) : null,
      );
      return {
        canOpenModal: Boolean(json?.can_open_modal),
        slots,
        reasons: Array.isArray(json?.reasons) ? (json.reasons as string[]) : [],
        settings: (json?.settings ?? null) as ExperimentalGroupSettingsPayload | null,
      };
    } catch (error: any) {
      modalToast.error(
        normalizeExperimentalGroupErrorMessage(
          error?.message,
          "Falha ao carregar turmas disponíveis.",
        ),
      );
      return null;
    } finally {
      setExperimentalGroupLoading(false);
    }
  }

  async function handleOpenExperimentalGroupModal(lead: AtendimentoLeadListItem) {
    if (!isLeadAssignedToAnyGroup(lead) && !leadHasNameForExperimentalGroup(lead)) {
      modalToast.warning(
        "Para atribuir uma turma a este registro, informe primeiro o nome.",
      );
      return;
    }
    setExperimentalGroupLead(lead);
    const result = await loadExperimentalGroupLeadData(lead);
    if (!result) return;

    const hasConfiguredSlots = Boolean(result.settings?.enabled) && (result.settings?.slots?.length ?? 0) >= 2;
    const hasOpenSlots = result.slots.some(
      (slot) => slot.available_seats > 0 || slot.is_current_lead_assigned,
    );

    if (result.reasons.includes("feature_disabled") || !hasConfiguredSlots) {
      modalToast.warning(
        "Ative a funcionalidade e configure pelo menos uma turma com dia e horário.",
      );
      return;
    }
    if (result.reasons.includes("missing_valid_phone")) {
      modalToast.warning("Esse registro precisa ter um telefone válido para entrar em uma turma.");
      return;
    }
    if (!result.slots.length) {
      modalToast.warning("Não tem nenhuma turma aberta no momento.");
      return;
    }
    if (!hasOpenSlots) {
      modalToast.warning("Todas as turmas estão cheias.");
      return;
    }

    setIsExperimentalGroupModalOpen(true);
  }

  async function handleConfirmSelectedExperimentalGroup(slot: ExperimentalGroupSlotPayload) {
    if (!experimentalGroupLead || experimentalGroupActionLoading) return;
    setExperimentalGroupActionLoading(true);
    try {
      const shouldHandleAsRecurring =
        slot.slot_type === "recorrente" ||
        String(slot.pair_category ?? "").trim().toLowerCase() === "recorrente";
      if (shouldHandleAsRecurring) {
        if (!slot.is_current_lead_assigned) {
          const assignRes = await fetch("/api/atendimento/experimental-group-classes/assign", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              lead_id: experimentalGroupLead.id,
              group_class_id: slot.group_class_id,
              professor_start_at: slot.professor_start_at,
              pair_id: slot.pair_id,
              slot_type: "recorrente",
            }),
          });
          if (handleForbiddenResponse(assignRes)) return;
          const assignJson = await assignRes.json().catch(() => null);
          if (!assignJson?.ok) {
            modalToast.error(
              normalizeExperimentalGroupErrorMessage(
                assignJson?.error,
                "Falha ao atribuir aluno à turma recorrente.",
              ),
            );
            return;
          }
        }

        const [, , refreshedGroupData] = await Promise.all([
          loadPanelLeads(),
          loadSummary({ silent: true }),
          loadExperimentalGroupLeadData(experimentalGroupLead),
        ]);
        const recurringAssignmentPersisted = Boolean(
          refreshedGroupData?.slots?.some(
            (candidate) =>
              String(candidate.pair_id ?? "").trim() === String(slot.pair_id ?? "").trim() &&
              candidate.is_current_lead_assigned,
          ),
        );
        if (!recurringAssignmentPersisted) {
          modalToast.error(
            "A turma recorrente não foi vinculada ao aluno. Recarregue a página e tente novamente.",
          );
          return;
        }
        modalToast.success("Registro convertido em aluno e vinculado à turma recorrente.");
        return;
      }

      let groupClassId = String(slot.group_class_id ?? "").trim();

      if (!slot.is_current_lead_assigned) {
        const assignRes = await fetch("/api/atendimento/experimental-group-classes/assign", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            lead_id: experimentalGroupLead.id,
            group_class_id: slot.group_class_id,
            professor_start_at: slot.professor_start_at,
            pair_id: slot.pair_id,
            slot_type: slot.slot_type,
          }),
        });
        if (handleForbiddenResponse(assignRes)) return;
        const assignJson = await assignRes.json().catch(() => null);
        if (!assignJson?.ok) {
          modalToast.error(
            normalizeExperimentalGroupErrorMessage(
              assignJson?.error,
              "Falha ao atribuir registro à turma.",
            ),
          );
          return;
        }
        groupClassId = String(assignJson?.group_class_id ?? groupClassId).trim();
      }

      if (!groupClassId) {
        modalToast.error("A turma selecionada não pôde ser preparada para confirmação.");
        return;
      }

      const lessonLinkForConfirmation =
        resolveExperimentalGroupLessonLinkForSlot(slot, groupClassId) || null;
      if (!lessonLinkForConfirmation) {
        await Promise.all([
          loadExperimentalGroupSettings(true),
          loadPanelLeads(),
          loadSummary({ silent: true }),
          loadExperimentalGroupLeadData(experimentalGroupLead),
        ]);
        setExperimentalGroupSelectedPairId(String(slot.pair_id ?? "").trim() || null);
        setIsExperimentalGroupModalOpen(false);
        modalToast.success(
          "Registro vinculado à turma com sucesso. Não esqueça de adicionar o link da aula na turma experimental.",
        );
        return;
      }

      const confirmRes = await fetch("/api/atendimento/experimental-group-classes/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          group_class_id: groupClassId,
          lesson_link: lessonLinkForConfirmation,
        }),
      });
      if (handleForbiddenResponse(confirmRes)) return;
      const confirmJson = await confirmRes.json().catch(() => null);
      if (!confirmJson?.ok) {
        if (confirmJson?.error === "missing_lesson_link") {
          modalToast.error("Adicione o link da aula experimental antes de confirmar a turma.");
          return;
        }
        modalToast.error(
          normalizeExperimentalGroupErrorMessage(
            confirmJson?.error,
            "Falha ao confirmar a turma.",
          ),
        );
        return;
      }
      await Promise.all([
        loadPanelLeads(),
        loadSummary({ silent: true }),
        loadExperimentalGroupLeadData(experimentalGroupLead),
      ]);
      modalToast.success("Turma confirmada.");
    } catch (error: any) {
      modalToast.error(
        normalizeExperimentalGroupErrorMessage(error?.message, "Falha ao confirmar a turma."),
      );
    } finally {
      setExperimentalGroupActionLoading(false);
    }
  }

  async function handleRemoveLeadFromExperimentalGroup(slot: ExperimentalGroupSlotPayload, leadId: string) {
    if (experimentalGroupActionLoading || !experimentalGroupLead) return;
    setExperimentalGroupActionLoading(true);
    const requestedGroupClassId = String(slot.group_class_id ?? "").trim();
    const requestedPairId = String(slot.pair_id ?? "").trim();
    const requestedSlotLooksConcrete =
      slot.slot_type === "recorrente"
        ? Boolean(requestedPairId || requestedGroupClassId)
        : Boolean(requestedGroupClassId);
    const resolvedSlot = requestedSlotLooksConcrete
      ? slot
      : resolveAssignedExperimentalGroupSlot({
          slots: experimentalGroupSlots,
          lead: experimentalGroupLead,
          leadSlotType: experimentalGroupLeadSlotType,
        }) ?? slot;
    try {
      const res = await fetch("/api/atendimento/experimental-group-classes/remove-member", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          group_class_id: resolvedSlot.group_class_id,
          pair_id: resolvedSlot.pair_id,
          slot_type: resolvedSlot.slot_type,
          lead_id: leadId,
        }),
      });
      if (handleForbiddenResponse(res)) return;
      const json = await res.json().catch(() => null);
      if (!json?.ok) {
        modalToast.error(
          normalizeExperimentalGroupErrorMessage(
            json?.error,
            resolvedSlot.slot_type === "recorrente"
              ? "Falha ao remover aluno da turma recorrente."
              : "Falha ao remover registro da turma.",
          ),
        );
        return;
      }
      setPanelLeads((current) =>
        current.map((item) => {
          if (item.id !== leadId) return item;
          if (resolvedSlot.slot_type === "recorrente") {
            const nextItem = {
              ...item,
              recurring_class_group_pair_id: null,
              recurring_class_group_status: null,
              recurring_class_status: null,
              recurring_class_weekday: null,
              recurring_class_weekday_label: null,
              recurring_class_professor_name: null,
              recurring_class_professor_phone: null,
              recurring_class_professor_time: null,
              recurring_class_lead_time: null,
              recurring_class_professor_timezone: null,
              recurring_class_lead_timezone: null,
              recurring_class_first_class_at: null,
              recurring_class_last_notified_occurrence_start_at: null,
              recurring_class_next_professor_date: null,
              recurring_class_next_professor_time: null,
              recurring_class_next_professor_start_at: null,
              recurring_class_next_lead_date: null,
              recurring_class_next_lead_time: null,
              recurring_class_next_lead_start_at: null,
              recurring_class_next_weekday_label: null,
              recurring_class_next_date: null,
              recurring_class_student_start_notification_sent_at: null,
              recurring_class_attendant_start_notification_sent_at: null,
            } as AtendimentoLeadListItem;
            if (json?.reverted_auto_conversion) {
              return {
                ...nextItem,
                status: null,
                funnel_stage: null,
                recurring_registration_step: null,
                recurring_registration_password: null,
                signup_password_raw_temp: null,
                payment_status: null,
                payment_confirmed_at: null,
                payment_rejected_at: null,
                recurring_payment_status: null,
                recurring_payment_confirmed_at: null,
                contract_status: null,
                contract_signed_at: null,
                contract_pdf_url: null,
                enrollment_number: null,
              } as unknown as AtendimentoLeadListItem;
            }
            return nextItem;
          }
          return {
            ...item,
            status: "aguardando_aula_experimental",
            funnel_stage: "aula_experimental_antecipada",
            experimental_class_mode_preference: null,
            experimental_class_group_interest: false,
            experimental_class_group_interest_at: null,
            experimental_class_group_class_id: null,
            experimental_class_group_status: null,
            experimental_class_status: null,
            experimental_class_booking_status: null,
            experimental_class_professor_date: null,
            experimental_class_professor_time: null,
            experimental_class_professor_start_at: null,
            experimental_class_lead_date: null,
            experimental_class_lead_time: null,
            experimental_class_lead_start_at: null,
            experimental_class_professor_name: null,
            experimental_class_professor_phone: null,
            experimental_class_booking_id: null,
            experimental_class_link: null,
            experimental_class_attendance_status: null,
            experimental_class_attendance_checked_at: null,
            experimental_class_student_notification_sent_at: null,
            experimental_class_attendant_notification_sent_at: null,
            experimental_class_registered_attendant_notification_sent_at: null,
            experimental_class_post_attendance_message_sent_at: null,
            experimental_class_booking: null,
            future_experimental_class_booking: null,
            latest_experimental_class_booking: null,
            latest_experimental_class_cancelled_at: new Date().toISOString(),
            latest_experimental_class_event: "experimental_class_cancelled",
          } as unknown as AtendimentoLeadListItem;
        }),
      );
      if (resolvedSlot.slot_type === "experimental") {
        setExperimentalGroupLead((current) =>
          current && current.id === leadId
            ? ({
                ...current,
                experimental_class_mode_preference: null,
                experimental_class_group_interest: false,
                experimental_class_group_interest_at: null,
                experimental_class_group_class_id: null,
                experimental_class_group_status: null,
                experimental_class_status: null,
                experimental_class_booking_status: null,
                experimental_class_professor_date: null,
                experimental_class_professor_time: null,
                experimental_class_professor_start_at: null,
                experimental_class_lead_date: null,
                experimental_class_lead_time: null,
                experimental_class_lead_start_at: null,
                experimental_class_professor_name: null,
                experimental_class_professor_phone: null,
                experimental_class_booking_id: null,
                experimental_class_link: null,
                experimental_class_attendance_status: null,
                experimental_class_attendance_checked_at: null,
                experimental_class_student_notification_sent_at: null,
                experimental_class_attendant_notification_sent_at: null,
                experimental_class_registered_attendant_notification_sent_at: null,
                experimental_class_post_attendance_message_sent_at: null,
                experimental_class_booking: null,
                future_experimental_class_booking: null,
                latest_experimental_class_booking: null,
                latest_experimental_class_cancelled_at: new Date().toISOString(),
                latest_experimental_class_event: "experimental_class_cancelled",
              } as AtendimentoLeadListItem)
            : current,
        );
        setExperimentalGroupSlots([]);
        setExperimentalGroupSelectedPairId(null);
        setExperimentalGroupSelectedDateId(null);
        setExperimentalGroupSelectedSlotId(null);
        setExperimentalGroupCanOpenModal(false);
        setExperimentalGroupLeadSlotType(null);
        setExperimentalGroupLead(null);
        setIsExperimentalGroupModalOpen(false);
      }
      if (resolvedSlot.slot_type === "experimental") {
        await Promise.all([
          loadSummary({ silent: true }),
          loadExperimentalGroupSettings(true),
        ]);
      } else {
        await Promise.all([
          loadPanelLeads(),
          loadSummary({ silent: true }),
          loadExperimentalGroupLeadData(experimentalGroupLead),
          loadExperimentalGroupSettings(true),
        ]);
      }
      modalToast.success(
        resolvedSlot.slot_type === "recorrente"
          ? "Aluno removido da turma recorrente. O dia e horário voltaram para o individual."
          : "Registro removido da turma. O agendamento voltou para o individual.",
      );
    } catch (error: any) {
      modalToast.error(
        normalizeExperimentalGroupErrorMessage(
          error?.message,
          resolvedSlot.slot_type === "recorrente"
            ? "Falha ao remover aluno da turma recorrente."
            : "Falha ao remover registro da turma.",
        ),
      );
    } finally {
      setExperimentalGroupActionLoading(false);
    }
  }

  async function handleToggleBotExperimental() {
    if (botExperimentalLoading) return;
    const nextDisabled = !botExperimentalDisabled;
    setBotExperimentalLoading(true);
    try {
      setBotExperimentalDisabled(nextDisabled);
      const res = await fetch("/api/atendimento/settings/experimental-class-bot", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ experimental_class_bot_disabled: nextDisabled }),
      });
      if (handleForbiddenResponse(res)) return;
      const json = await res.json().catch(() => null);
      if (!json?.ok) {
        setBotExperimentalDisabled(!nextDisabled);
        modalToast.error(String(json?.error ?? "Falha ao alternar bot."));
        return;
      }
      setBotExperimentalDisabled(Boolean((json as any).experimental_class_bot_disabled));
      modalToast.success(
        nextDisabled ? "Bot desativado." : "Bot ativado.",
      );
    } catch (e: any) {
      setBotExperimentalDisabled(!nextDisabled);
      modalToast.error(String(e?.message ?? "Falha ao alternar bot."));
    } finally {
      setBotExperimentalLoading(false);
    }
  }

  async function handleCopyMatriculaLink(lead: AtendimentoLeadListItem) {
    const url = buildRecurringClassUrl(lead);
    try {
      await navigator.clipboard.writeText(url);
      modalToast.success("Link de matrícula copiado.");
    } catch {
      try {
        const ta = document.createElement("textarea");
        ta.value = url;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
        modalToast.success("Link de matrícula copiado.");
      } catch {
        modalToast.error("Falha ao copiar.");
      }
    }
  }

  function handleOpenMatriculaLink(lead: AtendimentoLeadListItem) {
    try {
      window.open(buildRecurringClassUrl(lead), "_blank", "noopener,noreferrer");
    } catch {}
  }

  async function handleSaveObservacoes() {
    if (!selectedLead || observacoesSaving) return;
    setObservacoesSaving(true);
    try {
      const res = await fetch(`/api/atendimento/leads/${selectedLead.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ internal_notes: observacoesDraft }),
      });
      if (handleForbiddenResponse(res)) return;
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) throw new Error(json?.error ?? "Falha ao salvar observações.");
      modalToast.success("Observações salvas.");
      await loadPanelLeads();
    } catch (e) {
      modalToast.error(e instanceof Error ? e.message : "Falha ao salvar observações.");
    } finally {
      setObservacoesSaving(false);
    }
  }

  const [deletingSelectedLoading, setDeletingSelectedLoading] = useState(false);

  function handleOpenEditSelected() {
    if (!selectedLead) return;
    setEditLeadName(String(selectedLead.full_name ?? "").trim());
    setEditLeadPhone(applyPhoneInputMask(String(selectedLead.phone ?? "").trim()));
    setEditLeadCity(String((selectedLead as any).city ?? "").trim());
    setEditLeadState(String((selectedLead as any).state ?? "").trim());
    setEditLeadCountry(String((selectedLead as any).country ?? "").trim());
    setEditLeadTimezone(deriveLeadEffectiveTimeZone(selectedLead));
    setEditLeadOpen(true);
  }

  async function handleSaveEditSelected() {
    if (!selectedLead || editLeadSaving) return;
    const phoneDigits = String(editLeadPhone ?? "").replace(/\D/g, "");
    if (!phoneDigits) {
      modalToast.error("Telefone é obrigatório.");
      return;
    }
    try {
      setEditLeadSaving(true);
      const response = await fetch(`/api/atendimento/leads/${selectedLead.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          full_name: String(editLeadName ?? "").trim() || null,
          phone: phoneDigits,
        }),
      });
      const payload = (await response.json().catch(() => null)) as { ok?: boolean; lead?: AtendimentoLeadListItem; error?: string } | null;
      if (!response.ok || !payload?.ok) {
        modalToast.error(payload?.error ?? "Falha ao atualizar registro.");
        return;
      }
      if (payload.lead) {
        setPanelLeads((current) => current.map((item) => (item.id === selectedLead.id ? { ...item, ...payload.lead } : item)));
        if (selectedLead?.id === payload.lead.id) {
          setSelectedLeadId((prev) => prev);
        }
      }
      setEditLeadOpen(false);
      modalToast.success("Registro atualizado com sucesso.");
    } catch (error) {
      modalToast.error(error instanceof Error ? error.message : "Falha ao atualizar registro.");
    } finally {
      setEditLeadSaving(false);
    }
  }

  function handleOpenEditLocationSelected() {
    if (!selectedLead) return;
    setEditLocationCity(String((selectedLead as any).city ?? "").trim());
    setEditLocationState(String((selectedLead as any).state ?? "").trim());
    setEditLocationOpen(true);
  }

  async function handleSaveEditLocationSelected() {
    if (!selectedLead || editLocationSaving) return;
    try {
      setEditLocationSaving(true);
      const city = String(editLocationCity ?? "").trim() || null;
      const state = String(editLocationState ?? "").trim() || null;
      const phone = String((selectedLead as any)?.phone ?? "").trim() || null;
      const browserTz =
        typeof window !== "undefined" && typeof Intl !== "undefined"
          ? Intl.DateTimeFormat().resolvedOptions().timeZone || null
          : null;

      let resolvedTimeZone: string | null = null;
      let resolvedCountry: string | null = null;

      if (city || state) {
        const direct = city
          ? resolveTimeZoneFromCityInput({
              city,
              state: state ?? undefined,
              phone: phone ?? undefined,
              allowPhoneCountryFallback: true,
            })
          : null;
        if (direct?.timeZone) {
          resolvedTimeZone = direct.timeZone;
          resolvedCountry =
            direct.country === "BR"
              ? "Brasil"
              : direct.country === "US"
                ? "Estados Unidos"
                : direct.country === "PT"
                  ? "Portugal"
                  : null;
        } else {
          const studentTz = resolveStudentTimezone({
            city,
            state,
            phone,
            browserTimeZone: browserTz,
          });
          if (studentTz) resolvedTimeZone = studentTz;
        }
      }

      if (!resolvedTimeZone) {
        const phoneFb = inferTimeZoneFromPhoneCountryCode(phone);
        if (phoneFb?.timeZone) {
          resolvedTimeZone = phoneFb.timeZone;
          resolvedCountry =
            phoneFb.country === "BR"
              ? "Brasil"
              : phoneFb.country === "US"
                ? "Estados Unidos"
                : phoneFb.country === "PT"
                  ? "Portugal"
                  : null;
        }
      }

      if (!resolvedTimeZone && browserTz) {
        resolvedTimeZone = browserTz;
      }

      const body: { city: string | null; state: string | null; timezone?: string | null; country?: string | null } = {
        city,
        state,
      };
      if (resolvedTimeZone) body.timezone = resolvedTimeZone;
      if (resolvedCountry) body.country = resolvedCountry;

      const response = await fetch(`/api/atendimento/leads/${selectedLead.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload = (await response.json().catch(() => null)) as { ok?: boolean; lead?: AtendimentoLeadListItem; error?: string } | null;
      if (!response.ok || !payload?.ok) {
        modalToast.error(payload?.error ?? "Falha ao atualizar localização.");
        return;
      }
      if (payload.lead) {
        setPanelLeads((current) => current.map((item) => (item.id === selectedLead.id ? { ...item, ...payload.lead } : item)));
      }
      setEditLocationOpen(false);
      modalToast.success("Localização atualizada com sucesso.");
    } catch (error) {
      modalToast.error(error instanceof Error ? error.message : "Falha ao atualizar localização.");
    } finally {
      setEditLocationSaving(false);
    }
  }

  function handleOpenExperimentalBooking(
    lead: AtendimentoLeadListItem,
    context: "experimental" | "recurring" = "experimental",
  ) {
    const fullNameRaw = String(lead?.full_name ?? "").trim();
    if (!fullNameRaw) {
      modalToast.error("Cadastre o nome do aluno antes de agendar uma aula.");
      return;
    }
    setEditingExperimentalLead(lead);
    setExperimentalBookingModalContext(context);
    setSelectedExperimentalDateId(null);
    setSelectedExperimentalSlotId(null);
    setExperimentalAvailability(null);
    setIsEditExperimentalOpen(true);
    void (async () => {
      try {
        setLoadingExperimentalAvailability(true);
        const resp = await fetch(`/api/atendimento/leads/${encodeURIComponent(lead.id)}/experimental-booking/availability`, {
          method: "GET",
          cache: "no-store",
        });
        const json = (await resp.json().catch(() => null)) as any;
        if (resp.ok && json?.ok) {
          const dates = Array.isArray(json.dates) ? (json.dates as any[]) : [];
          const slotsByDate =
            json.slotsByDate && typeof json.slotsByDate === "object"
              ? (json.slotsByDate as Record<string, any[]>)
              : {};
          const lead_timezone =
            String(json.lead_timezone ?? deriveLeadEffectiveTimeZone(lead) ?? ATENDIMENTO_PROFESSOR_TIME_ZONE).trim() ||
            ATENDIMENTO_PROFESSOR_TIME_ZONE;
          setExperimentalAvailability({
            dates,
            slotsByDate,
            lead_timezone,
          });
          if (context === "experimental") {
            const booking = (lead as any)?.experimental_class_booking as any;
            const pDate = String(booking?.professor_date ?? "").slice(0, 10);
            const pTime = String(booking?.professor_time ?? "").trim();
            if (pDate && pTime) {
              const slotId = `${pDate}|${pTime}`;
              const maybeDate =
                dates.find((d) =>
                  Array.isArray(slotsByDate?.[String(d?.id ?? "")]) &&
                  (slotsByDate[String(d?.id ?? "")] as any[]).some(
                    (slot) => String(slot?.professorDate ?? "").slice(0, 10) === pDate,
                  ),
                ) ?? null;
              const maybeSlots = maybeDate && Array.isArray(slotsByDate?.[String(maybeDate.id ?? "")])
                ? (slotsByDate[String(maybeDate.id ?? "")] as any[])
                : [];
              if (maybeDate) {
                setSelectedExperimentalDateId(String(maybeDate.id));
              }
              if (maybeSlots.length && maybeSlots.some((s) => String(s?.id ?? "") === slotId)) {
                setSelectedExperimentalSlotId(slotId);
              }
            }
          } else {
            const recurringWeekday = normalizeRecurringWeekdayToken(
              (lead as any)?.recurring_class_weekday ?? (lead as any)?.recurring_class_weekday_label,
            );
            const recurringProfessorTime = normalizeScheduleTimeForComparison(
              (lead as any)?.recurring_class_professor_time ?? (lead as any)?.recurring_class_lead_time,
            );
            const recurringLeadTime = normalizeScheduleTimeForComparison(
              (lead as any)?.recurring_class_lead_time ?? (lead as any)?.recurring_class_professor_time,
            );
            const matchSlotInDate = (dateKey: string) => {
              const daySlots = Array.isArray(slotsByDate?.[dateKey]) ? (slotsByDate[dateKey] as any[]) : [];
              if (!daySlots.length || (!recurringProfessorTime && !recurringLeadTime)) return null as any;
              return daySlots.find((slot) => {
                const slotProfessorTime = normalizeScheduleTimeForComparison(slot?.professorTime);
                const slotLeadTime = normalizeScheduleTimeForComparison(slot?.leadTime ?? slot?.displayLabel);
                return (
                  (recurringProfessorTime && slotProfessorTime === recurringProfessorTime) ||
                  (recurringLeadTime && slotLeadTime === recurringLeadTime)
                );
              }) ?? null;
            };

            let matchedDate = null as any;
            if (recurringWeekday) {
              matchedDate =
                dates.find((date) => {
                  const weekdayKey = normalizeRecurringWeekdayToken(date?.weekday ?? date?.label ?? date?.displayLabel);
                  return weekdayKey === recurringWeekday;
                }) ?? null;
            }
            if (!matchedDate && (recurringProfessorTime || recurringLeadTime)) {
              for (const date of dates) {
                const dateKey = String(date?.id ?? "").trim();
                if (!dateKey) continue;
                if (matchSlotInDate(dateKey)) {
                  matchedDate = date;
                  break;
                }
              }
            }
            if (matchedDate) {
              const matchedDateId = String(matchedDate?.id ?? matchedDate?.professorDate ?? "").trim();
              const matchedDateKey = String(matchedDate?.id ?? matchedDate?.professorDate ?? "").trim();
              if (matchedDateId) {
                setSelectedExperimentalDateId(matchedDateId);
              }
              const matchedSlot = matchSlotInDate(matchedDateKey);
              if (matchedSlot?.id) {
                setSelectedExperimentalSlotId(String(matchedSlot.id));
              }
            }
          }
        } else {
          const err = json?.error ? String(json.error) : "Falha ao carregar dias disponíveis.";
          modalToast.error(err);
        }
      } catch (e) {
        modalToast.error(e instanceof Error ? e.message : "Falha ao carregar disponibilidade.");
      } finally {
        setLoadingExperimentalAvailability(false);
      }
    })();
  }

  function handleCloseExperimentalBooking() {
    setIsEditExperimentalOpen(false);
    setEditingExperimentalLead(null);
    setExperimentalBookingModalContext("experimental");
    setExperimentalAvailability(null);
    setSelectedExperimentalDateId(null);
    setSelectedExperimentalSlotId(null);
  }

  function handleOpenExpInfo(lead: AtendimentoLeadListItem | null) {
    if (!lead) return;
    setExpInfoLead(lead);
    setIsExpInfoOpen(true);
  }

  function handleCloseExpInfo() {
    setIsExpInfoOpen(false);
    setExpInfoLead(null);
  }

  function handleOpenRecurringInfo(lead: AtendimentoLeadListItem | null) {
    if (!lead) return;
    setRecurringInfoLead(lead);
    setIsRecurringInfoOpen(true);
  }

  function handleCloseRecurringInfo() {
    setIsRecurringInfoOpen(false);
    setRecurringInfoLead(null);
  }

  function handleOpenEditSenha() {
    if (!selectedLead) return;
    setEditSenhaValue(String((selectedLead as any).recurring_registration_password ?? "").trim());
    setIsEditSenhaOpen(true);
  }

  function handleCloseEditSenha() {
    if (editSenhaSaving) return;
    setIsEditSenhaOpen(false);
    setEditSenhaValue("");
  }

  async function handleSaveEditSenha() {
    if (!selectedLead || editSenhaSaving) return;
    const raw = String(editSenhaValue ?? "").trim();
    if (raw.length < 4) {
      modalToast.error("Senha inválida. Digite pelo menos 4 caracteres.");
      return;
    }
    try {
      setEditSenhaSaving(true);
      const response = await fetch(`/api/atendimento/leads/${selectedLead.id}/recurring-password`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ new_password: raw }),
      });
      const payload = (await response.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!response.ok || !payload?.ok) {
        modalToast.error(payload?.error ?? "Falha ao atualizar senha.");
        return;
      }
      setPanelLeads((current) => current.map((item) => (
        item.id === selectedLead.id
          ? {
              ...item,
              recurring_registration_password: raw,
              signup_password_raw_temp: raw,
            }
          : item
      )));
      setIsEditSenhaOpen(false);
      setEditSenhaValue("");
      modalToast.success("Senha atualizada com sucesso.");
    } catch (error) {
      modalToast.error(error instanceof Error ? error.message : "Falha ao atualizar senha.");
    } finally {
      setEditSenhaSaving(false);
    }
  }

  async function handleSaveExperimentalBooking() {
    const leadId = String(editingExperimentalLead?.id ?? "").trim();
    if (!leadId) {
      modalToast.error("Lead indisponível para editar aula experimental.");
      return;
    }
    const dates = experimentalAvailability?.dates ?? [];
    const slotsByDate = experimentalAvailability?.slotsByDate ?? {};
    if (!dates.length) {
      modalToast.error("Não há dias disponíveis para agendamento.");
      return;
    }
    if (!selectedExperimentalDateId) {
      modalToast.error("Selecione um dia disponível.");
      return;
    }
    const selectedDate = dates.find((d) => String(d?.id ?? "") === selectedExperimentalDateId);
    if (!selectedDate) {
      modalToast.error("Dia selecionado não está mais disponível.");
      return;
    }
    if (!selectedExperimentalSlotId) {
      modalToast.error("Selecione um horário disponível.");
      return;
    }
    const daySlots = Array.isArray(slotsByDate[String(selectedDate.id ?? "")])
      ? (slotsByDate[String(selectedDate.id ?? "")] as any[])
      : [];
    const selectedSlot = daySlots.find((s) => String(s?.id ?? "") === selectedExperimentalSlotId);
    if (!selectedSlot) {
      modalToast.error("Horário selecionado não está mais disponível.");
      return;
    }

    try {
      setSavingExperimentalLeadId(leadId);
      const existingBooking = (editingExperimentalLead as any)?.experimental_class_booking as any;
      const preservedLessonLink = String(existingBooking?.lesson_link ?? "").trim();
      const professorTimezone =
        String(existingBooking?.professor_timezone ?? ATENDIMENTO_PROFESSOR_TIME_ZONE).trim() ||
        ATENDIMENTO_PROFESSOR_TIME_ZONE;
      const leadTimezone =
        String(experimentalAvailability?.lead_timezone ?? deriveLeadEffectiveTimeZone(editingExperimentalLead) ?? ATENDIMENTO_PROFESSOR_TIME_ZONE).trim() ||
        ATENDIMENTO_PROFESSOR_TIME_ZONE;

      const professorDate = String(selectedSlot.professorDate ?? selectedDate.professorDate ?? "").slice(0, 10);
      const professorTime = String(selectedSlot.professorTime ?? "").trim();
      const leadDate = String(selectedSlot.leadDate ?? selectedDate.leadDate ?? professorDate).slice(0, 10);
      const leadTime = String(selectedSlot.leadTime ?? selectedSlot.displayLabel ?? professorTime).trim();
      let leadStartAtIso = "";
      let professorStartAtIso = "";
      try {
        const safeBuild = (d: string, t: string, tz: string) => {
          const dm = `${String(d ?? "").slice(0, 10)}`;
          const tm = `${String(t ?? "").trim()}`;
          if (!/^\d{4}-\d{2}-\d{2}$/.test(dm) || !/^\d{1,2}:\d{2}(:\d{2})?$/.test(tm)) return "";
          try {
            const z = (globalThis as any).Intl?.DateTimeFormat
              ? { timeZone: tz }
              : (void 0 as any);
            if (!z) return "";
            const ymd = dm.split("-");
            const hhmm = tm.split(":");
            const iso = new Date(
              Date.UTC(
                Number(ymd[0] ?? 0),
                Number(ymd[1] ?? 1) - 1,
                Number(ymd[2] ?? 1),
                Number(hhmm[0] ?? 0),
                Number(hhmm[1] ?? 0),
                Number(hhmm[2] ?? 0),
                0,
              ),
            );
            if (!Number.isFinite(iso.getTime())) return "";
            const utcIso = iso.toISOString();
            if (!tz || tz === "UTC" || tz === "Etc/UTC") return utcIso;
            if (typeof Intl !== "undefined" && typeof Intl.DateTimeFormat === "function") {
              const parts = new Intl.DateTimeFormat("en-US", {
                timeZone: tz,
                year: "numeric",
                month: "2-digit",
                day: "2-digit",
                hour: "2-digit",
                minute: "2-digit",
                second: "2-digit",
                hour12: false,
              }).formatToParts(iso);
              const map: Record<string, string> = {};
              for (const p of parts as any[]) {
                const tp = String(p?.type ?? "");
                const vl = String(p?.value ?? "");
                if (tp && vl) map[tp] = vl;
              }
              const y = map.year;
              const mo = map.month;
              const da = map.day;
              const hr = map.hour === "24" ? "00" : map.hour;
              const mi = map.minute;
              const se = map.second || "00";
              if (y && mo && da && hr && mi) {
                const asLocal = new Date(
                  Date.UTC(Number(y), Number(mo) - 1, Number(da), Number(hr), Number(mi), Number(se), 0),
                );
                const offMs = asLocal.getTime() - iso.getTime();
                const offsetMinutes = Math.round(offMs / 60000);
                if (Number.isFinite(offsetMinutes)) {
                  const newMs = iso.getTime() - offMs;
                  const result = new Date(newMs);
                  if (Number.isFinite(result.getTime())) {
                    return result.toISOString();
                  }
                }
              }
            }
            return utcIso;
          } catch {
            return "";
          }
        };
        leadStartAtIso = safeBuild(leadDate, leadTime, leadTimezone);
        professorStartAtIso = safeBuild(professorDate, professorTime, professorTimezone);
      } catch {
        leadStartAtIso = "";
        professorStartAtIso = "";
      }

      const body: Record<string, unknown> = {
        status: "scheduled",
        professor_date: professorDate,
        professor_time: professorTime,
        lead_date: leadDate,
        lead_time: leadTime,
        professor_timezone: professorTimezone,
        lead_timezone: leadTimezone,
      };
      if (preservedLessonLink) {
        body.lesson_link = preservedLessonLink;
      }

      const response = await fetch(`/api/atendimento/leads/${leadId}/experimental-booking`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload = (await response.json().catch(() => null)) as
        | {
            ok?: boolean;
            error?: string;
            booking?: Record<string, unknown> | null;
            lead_update?: {
              funnel_stage?: string | null;
              experimental_class_status?: string | null;
              updated_at?: string;
            } | null;
          }
        | null;
      if (!response.ok || !payload?.ok) {
        modalToast.error(payload?.error ?? "Falha ao salvar a aula experimental.");
        return;
      }

      setPanelLeads((current) =>
        current.map((item) => {
          if (item.id !== leadId) return item;
          const patch: any = { ...item };
          const applyLeadUpdateField = (targetKey: keyof any, srcKey: string) => {
            const v1 = String((payload?.lead_update as any)?.[srcKey] ?? "").trim();
            if (v1) (patch as any)[targetKey] = v1;
          };
          applyLeadUpdateField("funnel_stage", "funnel_stage");
          applyLeadUpdateField("experimental_class_status", "experimental_class_status");
          applyLeadUpdateField("updated_at", "updated_at");
          applyLeadUpdateField("experimental_class_lead_date", "experimental_class_lead_date");
          applyLeadUpdateField("experimental_class_lead_time", "experimental_class_lead_time");
          applyLeadUpdateField("experimental_class_professor_date", "experimental_class_professor_date");
          applyLeadUpdateField("experimental_class_professor_time", "experimental_class_professor_time");
          applyLeadUpdateField("experimental_class_lead_start_at", "experimental_class_lead_start_at");
          applyLeadUpdateField("experimental_class_professor_start_at", "experimental_class_professor_start_at");
          const fallbacks = [
            ["experimental_class_lead_date", leadDate],
            ["experimental_class_lead_time", leadTime],
            ["experimental_class_professor_date", professorDate],
            ["experimental_class_professor_time", professorTime],
            ["experimental_class_lead_start_at", leadStartAtIso],
            ["experimental_class_professor_start_at", professorStartAtIso],
          ] as const;
          for (const [k, v] of fallbacks) {
            if (!String((patch as any)?.[k] ?? "").trim() && String(v ?? "").trim()) {
              (patch as any)[k] = v;
            }
          }
          if (payload?.booking) {
            patch.experimental_class_booking = payload.booking;
            const bk = payload.booking as Record<string, unknown>;
            const bkProfessorDate = String(bk.professor_date ?? professorDate ?? "").trim();
            const bkProfessorTime = String(bk.professor_time ?? professorTime ?? "").trim();
            const bkLeadDate = String(bk.lead_date ?? leadDate ?? bkProfessorDate ?? "").trim();
            const bkLeadTime = String(bk.lead_time ?? leadTime ?? bkProfessorTime ?? "").trim();
            if (bkLeadDate && !String(patch.experimental_class_lead_date ?? "").trim()) patch.experimental_class_lead_date = bkLeadDate;
            if (bkLeadTime && !String(patch.experimental_class_lead_time ?? "").trim()) patch.experimental_class_lead_time = bkLeadTime;
            if (bkProfessorDate && !String(patch.experimental_class_professor_date ?? "").trim()) patch.experimental_class_professor_date = bkProfessorDate;
            if (bkProfessorTime && !String(patch.experimental_class_professor_time ?? "").trim()) patch.experimental_class_professor_time = bkProfessorTime;
            const bkLeadStartAt = String(bk.lead_start_at ?? "").trim();
            const bkProfessorStartAt = String(bk.professor_start_at ?? "").trim();
            if (bkLeadStartAt && !String(patch.experimental_class_lead_start_at ?? "").trim()) patch.experimental_class_lead_start_at = bkLeadStartAt;
            if (bkProfessorStartAt && !String(patch.experimental_class_professor_start_at ?? "").trim()) patch.experimental_class_professor_start_at = bkProfessorStartAt;
            if (bkLeadDate || bkLeadTime || bkProfessorDate || bkProfessorTime) {
              const bkIdOk = String(bk.id ?? "fallback").trim() || "fallback";
              patch.future_experimental_class_booking = {
                id: bkIdOk,
                status: String(bk.status ?? "scheduled").trim() || "scheduled",
                source: String(bk.source ?? "saved").trim().toLowerCase() !== "draft" ? String(bk.source ?? "table").trim() || "table" : "saved",
                lead_date: bkLeadDate || null,
                lead_time: bkLeadTime || null,
                professor_date: bkProfessorDate || null,
                professor_time: bkProfessorTime || null,
                lesson_link: String(bk.lesson_link ?? preservedLessonLink ?? "").trim() || null,
                lead_timezone: String(bk.lead_timezone ?? leadTimezone ?? "").trim() || null,
                professor_timezone: String(bk.professor_timezone ?? professorTimezone ?? "").trim() || null,
                attendance_status: String(bk.attendance_status ?? "").trim() || null,
                created_at: String(bk.created_at ?? new Date().toISOString()).trim(),
              };
            }
            if (!patch.funnel_stage || String(patch.funnel_stage).trim() === "") {
              patch.funnel_stage = "aula_experimental_agendada";
            }
            if (!patch.experimental_class_status || String(patch.experimental_class_status).trim() === "") {
              patch.experimental_class_status = "scheduled";
            }
          } else {
            if (!patch.funnel_stage || String(patch.funnel_stage).trim() === "") patch.funnel_stage = "aula_experimental_agendada";
            if (!patch.experimental_class_status || String(patch.experimental_class_status).trim() === "") patch.experimental_class_status = "scheduled";
            const hasAny =
              String(patch.experimental_class_lead_date ?? "").trim() ||
              String(patch.experimental_class_lead_time ?? "").trim() ||
              String(patch.experimental_class_professor_date ?? "").trim() ||
              String(patch.experimental_class_professor_time ?? "").trim();
            if (hasAny && !patch.future_experimental_class_booking) {
              patch.future_experimental_class_booking = {
                id: "fallback",
                status: "scheduled",
                source: "saved",
                lead_date: String(patch.experimental_class_lead_date ?? "").trim() || null,
                lead_time: String(patch.experimental_class_lead_time ?? "").trim() || null,
                professor_date: String(patch.experimental_class_professor_date ?? "").trim() || null,
                professor_time: String(patch.experimental_class_professor_time ?? "").trim() || null,
                lesson_link: String(preservedLessonLink ?? "").trim() || null,
                lead_timezone: String(leadTimezone ?? "").trim() || null,
                professor_timezone: String(professorTimezone ?? "").trim() || null,
                attendance_status: null,
                created_at: new Date().toISOString(),
              };
              if (!patch.experimental_class_booking) {
                patch.experimental_class_booking = { ...patch.future_experimental_class_booking };
              }
            }
          }
          if (!String(patch.updated_at ?? "").trim()) patch.updated_at = new Date().toISOString();
          return patch as AtendimentoLeadListItem;
        }),
      );

      try {
        const fresh = await fetch(`/api/atendimento/leads/${leadId}?skipEvents=1`, { cache: "no-store" })
          .then(async (r) => (r.ok ? r.json().catch(() => null) : null))
          .catch(() => null) as { ok?: boolean; lead?: Record<string, unknown> | null } | null;
        if (fresh?.ok && fresh.lead?.id) {
          setPanelLeads((current) =>
            current.map((item) => {
              if (item.id !== leadId) return item;
              const prior = { ...item } as Record<string, unknown>;
              const incoming = { ...(fresh.lead as Record<string, unknown>) };
              const merged: Record<string, unknown> = { ...prior, ...incoming };
              const keepLocalIfIncomingEmpty = [
                "experimental_class_lead_date",
                "experimental_class_lead_time",
                "experimental_class_professor_date",
                "experimental_class_professor_time",
                "experimental_class_lead_start_at",
                "experimental_class_professor_start_at",
                "experimental_class_status",
                "funnel_stage",
                "experimental_class_booking_id",
                "experimental_class_link",
                "experimental_class_professor_name",
                "experimental_class_professor_phone",
              ];
              for (const k of keepLocalIfIncomingEmpty) {
                const incV = String((incoming as any)?.[k] ?? "").trim();
                const locV = String((prior as any)?.[k] ?? "").trim();
                if (!incV && locV) (merged as any)[k] = locV;
              }
              const startAtKey = "professor_start_at";
              const pickBookingStartMs = (obj: any) => {
                if (!obj || typeof obj !== "object") return -1;
                const v =
                  String((obj as any)?.[startAtKey] ?? (obj as any)?.lead_start_at ?? "").trim();
                if (!v) return -1;
                const t = new Date(v).getTime();
                return Number.isFinite(t) && t > 0 ? t : -1;
              };
              const nestedBookingKeys = [
                "experimental_class_booking",
                "future_experimental_class_booking",
                "latest_experimental_class_booking",
              ] as const;
              for (const k of nestedBookingKeys) {
                const incMs = pickBookingStartMs(incoming?.[k]);
                const locMs = pickBookingStartMs(prior?.[k]);
                if (locMs > 0 && incMs <= 0) {
                  (merged as any)[k] = prior[k];
                  continue;
                }
                if (locMs > 0 && incMs > 0 && locMs > incMs) {
                  (merged as any)[k] = prior[k];
                }
              }
              if (
                !merged.latest_past_class_meta &&
                prior.latest_past_class_meta
              ) {
                merged.latest_past_class_meta = prior.latest_past_class_meta;
              }
              if (
                !merged.latest_experimental_class_cancelled_at &&
                prior.latest_experimental_class_cancelled_at
              ) {
                merged.latest_experimental_class_cancelled_at = prior.latest_experimental_class_cancelled_at;
              }
              if (
                !merged.latest_experimental_class_event &&
                prior.latest_experimental_class_event
              ) {
                merged.latest_experimental_class_event = prior.latest_experimental_class_event;
              }
              if (
                !String((merged as any).funnel_stage ?? "").trim() &&
                String((prior as any).funnel_stage ?? "").trim()
              ) {
                (merged as any).funnel_stage = (prior as any).funnel_stage;
              }
              if (
                !String((merged as any).experimental_class_status ?? "").trim() &&
                String((prior as any).experimental_class_status ?? "").trim()
              ) {
                (merged as any).experimental_class_status = (prior as any).experimental_class_status;
              }
              return merged as AtendimentoLeadListItem;
            }),
          );
        }
      } catch {
        // ignore fresh refetch error (optimistic patch already applied)
      }

      modalToast.success("Aula agendada.");
      handleCloseExperimentalBooking();
    } catch (error) {
      modalToast.error(error instanceof Error ? error.message : "Falha ao salvar a aula experimental.");
    } finally {
      setSavingExperimentalLeadId(null);
    }
  }

  function renderColorLegendModal() {
    const items: Array<{
      cor: string;
      titulo: string;
      descricao: string;
      ring?: string;
    }> = [
      {
        cor: "bg-[#ea580c]",
        titulo: "Laranja",
        descricao:
          "Cadastro incompleto em processo de agendamento para aula experimental.",
        ring: "ring-[3px] ring-[#c2410c]",
      },
      {
        cor: "bg-[#eab308]",
        titulo: "Amarelo",
        descricao:
          "Aula experimental agendada, mas falta selecionar o professor e adicionar o link da aula.",
        ring: "ring-[3px] ring-[#ca8a04]",
      },
      {
        cor: "bg-[#16a34a]",
        titulo: "Verde",
        descricao:
          "Registro com aula pronta para acontecer: professor e link definidos ou turma experimental já atribuída com dia e horário herdados.",
        ring: "ring-[3px] ring-[#15803d]",
      },
      {
        cor: "bg-[#2563eb]",
        titulo: "Azul",
        descricao:
          "Aluno em processo de cadastro de matrícula até finalmente se tornar aluno da plataforma.",
        ring: "ring-[3px] ring-[#1d4ed8]",
      },
    ];
    return (
      <AppModal
        open={showColorLegendModal}
        onClose={() => setShowColorLegendModal(false)}
        size="md"
        position="center"
        zIndexClass="z-[400]"
        fullScreenOnMobile={false}
        closeOnBackdrop
        closeOnEscape
      >
        <div className="flex w-full flex-col gap-0">
          <div className="flex shrink-0 items-center justify-between gap-3 pb-1">
            <div className="flex items-center gap-3 min-w-0">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[rgba(37,99,235,0.12)]">
                <Palette className="h-5 w-5 text-[#1d4ed8]" />
              </div>
              <div className="min-w-0">
                <h3 className="truncate text-[18px] font-bold leading-tight text-[var(--app-text-85)]">
                  Legenda das cores
                </h3>
                <div className="mt-0.5 text-[12px] text-[var(--app-text-55)]">
                  Entenda o que significa a cor do avatar de cada registro.
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowColorLegendModal(false)}
              aria-label="Fechar"
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] text-[var(--app-text-70)] hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-60"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-5 flex flex-col gap-3">
            {items.map((it) => (
              <div
                key={it.titulo}
                className="flex w-full items-start gap-3 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 py-3"
              >
                <div
                  className={[
                    "flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[14px] font-semibold !text-white transition-none shadow-[0_2px_6px_rgba(15,23,42,0.18)]",
                    it.cor,
                    it.ring ?? "",
                  ].join(" ")}
                >
                  {it.titulo.charAt(0)}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="text-[14px] font-bold leading-tight text-[var(--app-text-85)]">
                    {it.titulo}
                  </div>
                  <div className="mt-1 text-[13px] leading-snug text-[var(--app-text-60)]">
                    {it.descricao}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </AppModal>
    );
  }

  function renderEditLocationModal() {
    return (
      <AppModal
        open={editLocationOpen}
        onClose={() => {
          setEditLocationOpen(false);
        }}
        size="md"
        position="center"
        zIndexClass="z-[400]"
        fullScreenOnMobile={false}
        closeOnBackdrop={!editLocationSaving}
        closeOnEscape={!editLocationSaving}
      >
        <form className="flex w-full flex-col gap-0" onSubmit={(e) => { e.preventDefault(); void handleSaveEditLocationSelected(); }}>
          <div className="flex shrink-0 items-center justify-between gap-3 pb-1">
            <div className="flex items-center gap-3 min-w-0">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[rgba(234,88,12,0.15)]">
                <MapPin className="h-5 w-5 text-[#9a3412]" />
              </div>
              <div className="min-w-0">
                <h3 className="truncate text-[18px] font-bold leading-tight text-[var(--app-text-85)]">
                  Editar localização
                </h3>
                <div className="mt-0.5 text-[12px] text-[var(--app-text-55)]">
                  País e fuso horário são preenchidos automaticamente.
                </div>
              </div>
            </div>
            <button
              type="button"
              disabled={editLocationSaving}
              onClick={() => {
                setEditLocationOpen(false);
              }}
              aria-label="Fechar"
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] text-[var(--app-text-70)] hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-60"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-3">
            <div>
              <label className="text-xs font-semibold text-[var(--app-text-60)]">Estado</label>
              <input
                type="text"
                autoFocus
                value={editLocationState}
                onChange={(e) => setEditLocationState(e.target.value)}
                placeholder="Ex: MT, SP, FL, CA, Nova York"
                disabled={editLocationSaving}
                className="mt-1.5 w-full !bg-white rounded-xl border border-[var(--app-border)] px-4 py-2.5 text-[14px] font-medium text-[var(--app-text-85)] placeholder:text-[var(--app-text-45)] focus:border-[var(--app-accent-color)]/35 focus:ring-0 outline-none disabled:cursor-not-allowed disabled:opacity-60"
              />
            </div>

            <div>
              <label className="text-xs font-semibold text-[var(--app-text-60)]">Cidade</label>
              <input
                type="text"
                value={editLocationCity}
                onChange={(e) => setEditLocationCity(e.target.value)}
                placeholder="Ex: Cuiabá, Orlando, Lisboa"
                disabled={editLocationSaving}
                className="mt-1.5 w-full !bg-white rounded-xl border border-[var(--app-border)] px-4 py-2.5 text-[14px] font-medium text-[var(--app-text-85)] placeholder:text-[var(--app-text-45)] focus:border-[var(--app-accent-color)]/35 focus:ring-0 outline-none disabled:cursor-not-allowed disabled:opacity-60"
              />
            </div>
          </div>

          <div className="mt-5 flex shrink-0 flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end">
            <button
              type="button"
              onClick={() => {
                setEditLocationOpen(false);
              }}
              disabled={editLocationSaving}
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-5 text-[13px] font-semibold text-[var(--app-text-85)] hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-60"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={editLocationSaving}
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-transparent bg-[#ea580c] px-5 text-[13px] font-semibold !text-white shadow-none hover:bg-[#c2410c] active:bg-[#9a3412] transition-colors disabled:cursor-not-allowed disabled:opacity-60"
            >
              {editLocationSaving ? "Salvando…" : "Salvar localização"}
            </button>
          </div>
        </form>
      </AppModal>
    );
  }

  async function handleDeleteSelected() {
    if (!selectedLead || deletingSelectedLoading) return;
    const sl = selectedLead;
    const name = String(sl.full_name ?? "").trim() || "Registro sem nome";
    const phone = formatPhoneNumber(sl.phone, { defaultCountry: "BR", includeCountryCode: true }) || "Sem telefone";
    if (!window.confirm(`Excluir Registro?\n\n${name}\n${phone}\n\nEsta ação é permanente.`)) {
      return;
    }

    // ================ REGRA DE SELEÇÃO APÓS EXCLUIR ================
    // User pediu: "Quando excluir um registro deve ir para o registro
    // de baixo! e não voltar mais para: Selecione um registro".
    //
    // Estratégia:
    //   [1] Calcula a LISTA VISÍVEL ATUAL (filtered + página atual)
    //       ANTES da exclusão → é a que o usuário VÊ na tela (pagedFilteredLeads).
    //   [2] Acha o índice do selecionado NESSA lista visível.
    //   [3] Após remover, a "lista visível nova" terá o item de BAIXO
    //       do excluído exatamente no MESMO ÍNDICE.
    //   [4] Se era o ÚLTIMO item da página → pega o novo último da página
    //       (que passa a ser o anterior do excluído, se a página não
    //       reduziu; ou reduz página para safePage-1 se safePage>1).
    //   [5] Se ficou vazio (0) → null.
    const q = searchQuery.trim().toLowerCase();
    const filtersWithQuickInjectedPre: LeadFilters = { ...activeFilters };
    if (typeof window !== "undefined") {
      try {
        const qsPre = new URLSearchParams(window.location.search);
        const raw = qsPre.get("quickStatusList") ?? qsPre.get("quick") ?? qsPre.get("qs") ?? "";
        if (raw) {
          const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
          const ids: string[] = [];
          for (const p of parts) {
            if (!p) continue;
            if (p.startsWith("quick__")) ids.push(p);
            else ids.push(`quick__${p}`);
          }
          if (ids.length > 0) {
            (filtersWithQuickInjectedPre as any).quickStatusList = Array.from(new Set([
              ...(Array.isArray((filtersWithQuickInjectedPre as any).quickStatusList)
                ? ((filtersWithQuickInjectedPre as any).quickStatusList as string[])
                : []),
              ...ids,
            ]));
          }
        }
      } catch {}
    }
    let filteredBefore = applyFiltersToLeads(panelLeads, filtersWithQuickInjectedPre);
    if (q) filteredBefore = filteredBefore.filter((l) => leadMatchesSearchQuery(l, q));

    // Página antes (usa safePage para compatibilidade com a página que o usuário vê):
    const totalBefore = filteredBefore.length;
    const totalPagesBefore = Math.max(1, Math.ceil(totalBefore / LIST_PAGE_SIZE));
    const safePageBefore = Math.min(safePage, totalPagesBefore);
    const pagedStartBefore = (safePageBefore - 1) * LIST_PAGE_SIZE;
    const pagedEndBefore = pagedStartBefore + LIST_PAGE_SIZE;
    const visibleListBefore = filteredBefore.slice(pagedStartBefore, pagedEndBefore);

    // Índice do selecionado NA LISTA VISÍVEL (0-based):
    const idxInVisible = visibleListBefore.findIndex((l) => l.id === sl.id);

    try {
      setDeletingSelectedLoading(true);
      const response = await fetch(`/api/atendimento/leads/${sl.id}`, { method: "DELETE" });
      const payload = (await response.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!response.ok || !payload?.ok) {
        modalToast.error(payload?.error ?? "Falha ao excluir registro.");
        return;
      }
      suppressAutoSelectUntilRef.current = Date.now() + 10000;
      explicitSelectLockRef.current = true;

      // ========== PASSO 1: remove de panelLeads (igual antes) ==========
      const panelLeadsAfter = panelLeads.filter((item) => item.id !== sl.id);
      setPanelLeads(panelLeadsAfter);
      setSummary((current) => ({ ...current, totalLeads: Math.max(0, (current.totalLeads ?? 0) - 1) }));

      // ========== PASSO 2: calcula "lista visível DEPOIS" ==========
      // Aplica os MESMOS filtros + search no panelLeadsAfter:
      const filtersWithQuickInjectedPost: LeadFilters = { ...activeFilters };
      if (typeof window !== "undefined") {
        try {
          const qsPost = new URLSearchParams(window.location.search);
          const raw = qsPost.get("quickStatusList") ?? qsPost.get("quick") ?? qsPost.get("qs") ?? "";
          if (raw) {
            const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
            const ids: string[] = [];
            for (const p of parts) {
              if (!p) continue;
              if (p.startsWith("quick__")) ids.push(p);
              else ids.push(`quick__${p}`);
            }
            if (ids.length > 0) {
              (filtersWithQuickInjectedPost as any).quickStatusList = Array.from(new Set([
                ...(Array.isArray((filtersWithQuickInjectedPost as any).quickStatusList)
                  ? ((filtersWithQuickInjectedPost as any).quickStatusList as string[])
                  : []),
                ...ids,
              ]));
            }
          }
        } catch {}
      }
      let filteredAfter = applyFiltersToLeads(panelLeadsAfter, filtersWithQuickInjectedPost);
      if (q) filteredAfter = filteredAfter.filter((l) => leadMatchesSearchQuery(l, q));

      const totalAfter = filteredAfter.length;
      const totalPagesAfter = Math.max(1, Math.ceil(totalAfter / LIST_PAGE_SIZE));

      // Página depois: tenta manter safePageBefore; se a página foi apagada
      // (o totalPages reduziu e safePageBefore > totalPagesAfter), cai para
      // a nova última página.
      const safePageAfter = Math.min(safePageBefore, totalPagesAfter);
      const pagedStartAfter = (safePageAfter - 1) * LIST_PAGE_SIZE;
      const pagedEndAfter = pagedStartAfter + LIST_PAGE_SIZE;
      const visibleListAfter = filteredAfter.slice(pagedStartAfter, pagedEndAfter);

      // ========== PASSO 3: escolhe próximo selecionado ==========
      let nextId: string | null = null;
      if (visibleListAfter.length > 0 && idxInVisible >= 0) {
        // 3a) Tem item no MESMO índice (excluído não era o último da página)?
        if (idxInVisible < visibleListAfter.length) {
          nextId = visibleListAfter[idxInVisible].id;
        }
        // 3b) Senão, excluído era o último item da lista visível → pega NOVO ÚLTIMO
        //     (que é o item de CIMA, porque o último foi apagado):
        else {
          nextId = visibleListAfter[visibleListAfter.length - 1].id;
        }
      } else if (filteredAfter.length > 0) {
        // Fallback (raro): idxInVisible não encontrado mas tem gente → primeiro da página.
        nextId = visibleListAfter[0]?.id ?? filteredAfter[0].id ?? null;
      }
      // Garantia FINAL: nextId só é válido se EXISTIR em filteredAfter.
      // Se por algum motivo o visibleListAfter não contiver o nextId (ex: página
      // mudou, filtro mudou no meio tempo), pega o primeiro de filteredAfter.
      if (nextId != null && !filteredAfter.some((l) => l.id === nextId)) {
        nextId = filteredAfter[0]?.id ?? null;
      }

      // ========== PASSO 4: aplica seleção + TRAVA contra reset de página ==========
      // (ROOT CAUSE ACHADO: o useEffect L2008 roda ao panelLeads.length mudar
      //  e seta leadListPage = 1. Isso apaga o nextId que estava na página 2+
      //  e a tela volta para "Selecione um registro". Solução: TRAVAR o
      //  preventResetPageUntilRef por ~50ms + SEMPRE setar safePageAfter MANUAL
      //  logo antes de setSelectedLeadId.)
      preventResetPageUntilRef.current = Date.now() + 80;

      // Garante que a página atual é a safePageAfter SEMPRE (mesmo que igual):
      setLeadListPage(safePageAfter);

      if (nextId != null) {
        // Aplica o setState VÁRIAS vezes em micro/novos eventos para
        // sobreviver ao React StrictMode batching (que às vezes perde o
        // primeiro setState em flows com await + múltiplos setters).
        // Ordem: rAF (antes do paint) → setTimeout 0 → setTimeout 50ms.
        setSelectedLeadId(nextId);
        requestAnimationFrame(() => setSelectedLeadId(nextId));
        setTimeout(() => setSelectedLeadId(nextId), 0);
        setTimeout(() => {
          setSelectedLeadId(nextId);
          // Libera o lock de seleção explícita DEPOIS dos setters, para
          // garantir que nenhum useEffect "consertou" de volta para null.
          explicitSelectLockRef.current = false;
        }, 60);
        setTimeout(() => {
          preventResetPageUntilRef.current = 0;
        }, 200);
      } else {
        // 0 registros restantes → AQUI SIM pode ir para null (era o único registro do user).
        setSelectedLeadId(null);
        setTimeout(() => {
          explicitSelectLockRef.current = false;
          preventResetPageUntilRef.current = 0;
        }, 60);
      }

      setShowMobileLeadModal(false);
      modalToast.success("Registro excluído com sucesso.");
    } catch (error) {
      modalToast.error(error instanceof Error ? error.message : "Falha ao excluir registro.");
    } finally {
      setDeletingSelectedLoading(false);
    }
  }

  useEffect(() => {
    setLoading(true);
    Promise.all([loadSummary(), loadPanelLeads(), loadBotExperimentalSetting(), loadExperimentalGroupSettings(true)])
      .then(() => {
        setLoadError(null);
        initialLoadCompletedRef.current = true;
      })
      .finally(() => {
        setLoading(false);
      });
  }, [loadPanelLeads, loadSummary]);

  useEffect(() => {
    if (fallbackRefreshIntervalRef.current != null) return;
    fallbackRefreshIntervalRef.current = window.setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      void loadSummary({ silent: true });
      void loadPanelLeads();
    }, 15000);

    return () => {
      if (fallbackRefreshIntervalRef.current != null) {
        window.clearInterval(fallbackRefreshIntervalRef.current);
        fallbackRefreshIntervalRef.current = null;
      }
    };
  }, [loadPanelLeads, loadSummary]);

  useEffect(() => {
    const channel = supabase
      .channel("atendimento-private-dashboard")
      .on("postgres_changes", { event: "*", schema: "public", table: "atendimento_leads" }, () => {
        void loadSummary({ silent: true });
        void loadPanelLeads();
      })
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "atendimento_conversations" },
        () => {
          void loadSummary({ silent: true });
          void loadPanelLeads();
        },
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "atendimento_messages" },
        () => {
          void loadSummary({ silent: true });
        },
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "atendimento_experimental_class_bookings" },
        () => {
          void loadSummary({ silent: true });
          void loadPanelLeads();
        },
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "atendimento_experimental_group_classes" },
        () => {
          void loadPanelLeads();
        },
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "atendimento_experimental_group_class_members" },
        () => {
          void loadPanelLeads();
        },
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "app_settings" },
        () => {
          void loadExperimentalGroupSettings(true);
        },
      )
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "atendimento_history_events" },
        () => {
          void loadSummary({ silent: true });
          void loadPanelLeads();
        },
      )
      .subscribe((status) => {
        if (status === "SUBSCRIBED") {
          realtimeSubscribedRef.current = true;
          return;
        }
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          realtimeSubscribedRef.current = false;
          void loadSummary({ silent: true });
          void loadPanelLeads();
        }
      });

    return () => {
      realtimeSubscribedRef.current = false;
      supabase.removeChannel(channel);
    };
  }, [loadPanelLeads, loadSummary, supabase]);

  useEffect(() => {
    const onRefetchRequest = () => {
      void loadSummary({ silent: true });
      void loadPanelLeads();
    };
    window.addEventListener("autobot:atendimento-refetch", onRefetchRequest as EventListener);
    return () => window.removeEventListener("autobot:atendimento-refetch", onRefetchRequest as EventListener);
  }, [loadPanelLeads, loadSummary]);

  function renderCreateLeadModal() {
    function resetForm() {
      setCreateLeadPhone("");
      setCreateLeadName("");
      setCreateLeadSaving(false);
    }
    async function handleSubmit(e: React.FormEvent) {
      e.preventDefault();
      if (createLeadSaving) return;
      const phone = String(createLeadPhone ?? "").replace(/\D/g, "").trim();
      if (!phone) {
        modalToast.error("Informe o telefone do registro.");
        return;
      }
      setCreateLeadSaving(true);
      try {
        const res = await fetch("/api/atendimento/leads/criar-manual", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            phone,
            full_name: String(createLeadName ?? "").trim() || null,
          }),
        });
        if (handleForbiddenResponse(res)) return;
        const json = await res.json().catch(() => null);
        if (!res.ok || !json?.ok) {
          const msg = json?.error ?? "Não foi possível cadastrar.";
          if (res.status === 409) {
            modalToast.error(msg);
          } else {
            modalToast.error(msg);
          }
          return;
        }
        modalToast.success("Registro cadastrado com sucesso.");
        setCreateLeadOpen(false);
        resetForm();
        await Promise.all([loadSummary({ silent: true }), loadPanelLeads()]);
        if (json?.lead?.id) {
          setSelectedLeadId(String(json.lead.id));
          if (isMobileViewport) setShowMobileLeadModal(true);
        }
      } catch (e) {
        modalToast.error(e instanceof Error ? e.message : "Falha ao cadastrar.");
      } finally {
        setCreateLeadSaving(false);
      }
    }

    return (
      <AppModal
        open={createLeadOpen}
        onClose={() => {
          setCreateLeadOpen(false);
          resetForm();
        }}
        size="md"
        position="center"
        zIndexClass="z-[400]"
        fullScreenOnMobile={false}
        closeOnBackdrop={!createLeadSaving}
        closeOnEscape={!createLeadSaving}
      >
        <form className="flex w-full flex-col gap-0" onSubmit={handleSubmit}>
          <div className="flex shrink-0 items-center justify-between gap-3 pb-1">
            <div className="flex items-center gap-3 min-w-0">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[rgba(234,88,12,0.15)]">
                <Plus className="h-5 w-5 text-[#9a3412]" />
              </div>
              <div className="min-w-0">
                <h3 className="truncate text-[18px] font-bold leading-tight text-[var(--app-text-85)]">
                  Novo registro
                </h3>
                <div className="mt-0.5 text-[12px] text-[var(--app-text-55)]">
                  Cadastre um número para iniciar o atendimento.
                </div>
              </div>
            </div>
            <button
              type="button"
              disabled={createLeadSaving}
              onClick={() => {
                setCreateLeadOpen(false);
                resetForm();
              }}
              aria-label="Fechar"
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] text-[var(--app-text-70)] hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-60"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-4 flex flex-col gap-3">
            <div>
              <label className="text-xs font-semibold text-[var(--app-text-60)]">
                Telefone <span className="text-[#ea580c]">*</span>
              </label>
              <input
                type="tel"
                autoFocus
                required
                value={createLeadPhone}
                onChange={(e) => setCreateLeadPhone(applyPhoneInputMask(e.target.value))}
                placeholder="+55 (65) 99999-9999"
                disabled={createLeadSaving}
                className="mt-1.5 w-full !bg-white rounded-xl border border-[var(--app-border)] px-4 py-2.5 text-[14px] font-medium text-[var(--app-text-85)] placeholder:text-[var(--app-text-45)] focus:border-[var(--app-accent-color)]/35 focus:ring-0 outline-none disabled:cursor-not-allowed disabled:opacity-60"
              />
              <div className="mt-1.5 text-[11px] text-[var(--app-text-50)]">
                Preencha ou cole o número. Formata automático: +55 (65) 99999-9999 / +1 (555) 555-1234 / +351 912 345 678
              </div>
            </div>

            <div>
              <label className="text-xs font-semibold text-[var(--app-text-60)]">Nome</label>
              <input
                type="text"
                value={createLeadName}
                onChange={(e) => setCreateLeadName(e.target.value)}
                placeholder="Nome completo (opcional)"
                disabled={createLeadSaving}
                className="mt-1.5 w-full !bg-white rounded-xl border border-[var(--app-border)] px-4 py-2.5 text-[14px] font-medium text-[var(--app-text-85)] placeholder:text-[var(--app-text-45)] focus:border-[var(--app-accent-color)]/35 focus:ring-0 outline-none disabled:cursor-not-allowed disabled:opacity-60"
              />
            </div>
          </div>

          <div className="mt-5 flex shrink-0 flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end">
            <button
              type="button"
              onClick={() => {
                setCreateLeadOpen(false);
                resetForm();
              }}
              disabled={createLeadSaving}
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-5 text-[13px] font-semibold text-[var(--app-text-85)] hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-60"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={createLeadSaving || !String(createLeadPhone ?? "").replace(/\D/g, "").trim()}
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-transparent bg-[#ea580c] px-5 text-[13px] font-semibold !text-white shadow-none hover:bg-[#c2410c] active:bg-[#9a3412] transition-colors disabled:cursor-not-allowed disabled:opacity-60"
            >
              {createLeadSaving ? "Cadastrando…" : "Cadastrar registro"}
            </button>
          </div>
        </form>
      </AppModal>
    );
  }

  function renderEditLeadModal() {
    return (
      <AppModal
        open={editLeadOpen}
        onClose={() => {
          setEditLeadOpen(false);
        }}
        size="md"
        position="center"
        zIndexClass="z-[400]"
        fullScreenOnMobile={false}
        closeOnBackdrop={!editLeadSaving}
        closeOnEscape={!editLeadSaving}
      >
        <form className="flex w-full flex-col gap-0" onSubmit={(e) => { e.preventDefault(); void handleSaveEditSelected(); }}>
          <div className="flex shrink-0 items-center justify-between gap-3 pb-1">
            <div className="flex items-center gap-3 min-w-0">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[rgba(234,88,12,0.15)]">
                <Pencil className="h-5 w-5 text-[#9a3412]" />
              </div>
              <div className="min-w-0">
                <h3 className="truncate text-[18px] font-bold leading-tight text-[var(--app-text-85)]">
                  Editar registro
                </h3>
                <div className="mt-0.5 text-[12px] text-[var(--app-text-55)]">
                  Atualize os dados do registro selecionado.
                </div>
              </div>
            </div>
            <button
              type="button"
              disabled={editLeadSaving}
              onClick={() => {
                setEditLeadOpen(false);
              }}
              aria-label="Fechar"
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] text-[var(--app-text-70)] hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-60"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-4 flex flex-col gap-3">
            <div className="grid grid-cols-1 gap-3">
              <div>
                <label className="text-xs font-semibold text-[var(--app-text-60)]">
                  Telefone <span className="text-[#ea580c]">*</span>
                </label>
                <input
                  type="tel"
                  autoFocus
                  required
                  value={editLeadPhone}
                  onChange={(e) => setEditLeadPhone(applyPhoneInputMask(e.target.value))}
                  placeholder="+55 (65) 99999-9999"
                  disabled={editLeadSaving}
                  className="mt-1.5 w-full !bg-white rounded-xl border border-[var(--app-border)] px-4 py-2.5 text-[14px] font-medium text-[var(--app-text-85)] placeholder:text-[var(--app-text-45)] focus:border-[var(--app-accent-color)]/35 focus:ring-0 outline-none disabled:cursor-not-allowed disabled:opacity-60"
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-[var(--app-text-60)]">Nome</label>
                <input
                  type="text"
                  value={editLeadName}
                  onChange={(e) => setEditLeadName(e.target.value)}
                  placeholder="Nome completo (opcional)"
                  disabled={editLeadSaving}
                  className="mt-1.5 w-full !bg-white rounded-xl border border-[var(--app-border)] px-4 py-2.5 text-[14px] font-medium text-[var(--app-text-85)] placeholder:text-[var(--app-text-45)] focus:border-[var(--app-accent-color)]/35 focus:ring-0 outline-none disabled:cursor-not-allowed disabled:opacity-60"
                />
              </div>
            </div>
          </div>

          <div className="mt-5 flex shrink-0 flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end">
            <button
              type="button"
              onClick={() => {
                setEditLeadOpen(false);
              }}
              disabled={editLeadSaving}
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-5 text-[13px] font-semibold text-[var(--app-text-85)] hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-60"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={editLeadSaving || !String(editLeadPhone ?? "").replace(/\D/g, "").trim()}
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-transparent bg-[#ea580c] px-5 text-[13px] font-semibold !text-white shadow-none hover:bg-[#c2410c] active:bg-[#9a3412] transition-colors disabled:cursor-not-allowed disabled:opacity-60"
            >
              {editLeadSaving ? "Salvando…" : "Salvar alterações"}
            </button>
          </div>
        </form>
      </AppModal>
    );
  }

  function renderMetricsModal() {
    const items: Array<{ label: string; value: number; icon: React.ReactNode; tone: "default" | "success" | "warning" | "info" | "danger" }> = [
      { label: "Total de registros", value: summary.totalLeads, icon: <UserRound className="h-5 w-5" />, tone: "default" },
      { label: "Aulas experimentais agendadas", value: summary.aulasExperimentaisAgendadas, icon: <CalendarIcon className="h-5 w-5" />, tone: "success" },
      { label: "Alunos", value: summary.matriculados, icon: <ExternalLink className="h-5 w-5" />, tone: "success" },
    ];
    return (
      <AppModal
        open={showMetricsModal}
        onClose={() => setShowMetricsModal(false)}
        size="xl"
        position="center"
        zIndexClass="z-[400]"
      >
        <div className="flex w-full flex-col gap-0">
          {/* Header modal */}
          <div className="flex shrink-0 items-center justify-between gap-3 pb-2">
            <div className="flex items-center gap-3 min-w-0">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[rgba(234,88,12,0.15)]">
                <BarChart3 className="h-5 w-5 text-[#9a3412]" />
              </div>
              <div className="min-w-0">
                <h3 className="truncate text-[18px] font-bold leading-tight text-[var(--app-text-85)]">
                  Métricas e resumo
                </h3>
                <div className="mt-0.5 text-[12px] text-[var(--app-text-55)]">
                  Visão geral dos registros e do funil.
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowMetricsModal(false)}
              aria-label="Fechar métricas"
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] text-[var(--app-text-70)] hover:bg-[var(--app-hover)]"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
                <path d="M18 6 6 18" />
                <path d="m6 6 12 12" />
              </svg>
            </button>
          </div>

          {/* Cards métricas */}
          <div className="mt-4 grid w-full grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {items.map((it) => {
              const toneClasses =
                "border-[var(--app-border)] bg-[var(--app-solid-surface-2)]";
              const iconTone =
                "text-[var(--app-text-70)]";
              return (
                <div
                  key={it.label}
                  className={`flex items-start justify-between gap-3 overflow-hidden rounded-2xl border p-4 shadow-none ${toneClasses}`}
                >
                  <div className="min-w-0">
                    <div className={`text-[11px] font-semibold uppercase tracking-[0.08em] ${iconTone}`}>
                      {it.label}
                    </div>
                    <div className="mt-1 text-[22px] font-semibold leading-tight text-[var(--app-text-85)]">
                      {it.value.toLocaleString("pt-BR")}
                    </div>
                  </div>
                  <div className={`mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--app-solid-surface)] border border-[var(--app-border)] ${iconTone}`}>
                    {it.icon}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </AppModal>
    );
  }

  function renderFiltersModal() {
    // ==================== NOVO SISTEMA DE STATUS (RECRIADO DO ZERO) ====================
    // 4 opções sintéticas, divididas em 2 grupos visuais.
    //
    // GRUPO 1 — Aulas Experimentais:
    //   (1) Aulas Experimentais Agendadas
    //   (2) Aulas Experimentais Incompletas
    //
    // GRUPO 2 — Matrícula:
    //   (3) Matrículas Incompletas
    //   (4) Matriculados
    //
    // RADIO: só uma opção selecionada por vez (exclusivo).
    // Nenhum reuso do stageOptions/statusOptions antigo.
    // ==================================================================================
    const STATUS_QUICK_OPTIONS: Array<{
      id: string;
      label: string;
      group: "Aulas Experimentais" | "Matrícula";
    }> = [
      { id: "quick__experimental_agendada", label: "Aulas Experimentais Agendadas", group: "Aulas Experimentais" },
      { id: "quick__experimental_incompleta", label: "Aulas Experimentais Incompletas", group: "Aulas Experimentais" },
      { id: "quick__matricula_incompleta", label: "Matrículas Incompletas", group: "Matrícula" },
      { id: "quick__matriculado", label: "Matriculados", group: "Matrícula" },
    ];
    const quickSelected: string = (() => {
      const raw = (draftFilters as any)?.quickStatusList as string[] | string | undefined;
      if (!raw) return "";
      const arr = Array.isArray(raw) ? raw : [String(raw)];
      return arr[0] ?? "";
    })();
    const toggleQuickStatus = (id: string) => {
      setDraftFilters((p) => {
        const prevRaw = (p as any)?.quickStatusList as string[] | string | undefined;
        const prevArr: string[] = prevRaw
          ? Array.isArray(prevRaw)
            ? prevRaw
            : [String(prevRaw)]
          : [];
        const jaSelecionado = prevArr.includes(id);
        const nextArr = jaSelecionado ? [] : [id];
        return {
          ...p,
          quickStatusList: nextArr as any,
          statusList: [],
          stageList: [],
          bookingLeadIds: undefined as any,
          bookingDateFrom: undefined as any,
          bookingDateTo: undefined as any,
          bookingProfessorName: undefined as any,
          bookingPhone: undefined as any,
          bookingPhoneDigits: undefined as any,
        };
      });
    };
    const quickGroups = new Map<string, Array<{ id: string; label: string }>>();
    for (const opt of STATUS_QUICK_OPTIONS) {
      const arr = quickGroups.get(opt.group) ?? [];
      arr.push({ id: opt.id, label: opt.label });
      quickGroups.set(opt.group, arr);
    }

    const countryOptions = Array.from(
      new Set(panelLeads.map((l) => String(l.country ?? "").trim()).filter(Boolean)),
    ).sort();
    const stateOptions = Array.from(
      new Set(panelLeads.map((l) => String(l.state ?? "").trim()).filter(Boolean)),
    ).sort();

    const toggle = (key: keyof LeadFilters, value: string) => {
      setDraftFilters((prev) => {
        const arr = Array.isArray(prev[key]) ? [...(prev[key] as string[])] : [];
        const idx = arr.indexOf(value);
        if (idx >= 0) arr.splice(idx, 1);
        else arr.push(value);
        return { ...prev, [key]: arr } as LeadFilters;
      });
    };

    const isFilled = Object.values(draftFilters).some((v) =>
      Array.isArray(v) ? v.length > 0 : Boolean(v),
    );

    function headerPill(title: string, items: string[], key: keyof LeadFilters) {
      const quickLabels: Record<string, string> = {
        quick__experimental_agendada: "Aulas Experimentais Agendadas",
        quick__experimental_incompleta: "Aulas Experimentais Incompletas",
        quick__matricula_incompleta: "Matrículas Incompletas",
        quick__matriculado: "Matriculados",
      };
      return (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-bold uppercase tracking-[0.08em] text-[var(--app-text-60)] mr-1">
            {title}
          </span>
          {items.length === 0 ? (
            <span className="text-[12px] text-[var(--app-text-50)]">Todos</span>
          ) : (
            items.map((v) => {
              const label =
                key === "quickStatusList"
                  ? quickLabels[v] ?? v
                  : key === "statusList"
                  ? STATUS_LABELS[v] ?? v
                  : key === "stageList"
                  ? v === "experimental_class_incomplete"
                    ? "Aulas Experimentais Incompletas"
                    : STAGE_LABELS[v] ?? v
                  : v;
              const toggleFn =
                key === "quickStatusList"
                  ? () => toggleQuickStatus(v)
                  : () => toggle(key, v);
              return (
                <button
                  key={v}
                  type="button"
                  onClick={toggleFn}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-2.5 py-1 text-[11px] font-semibold text-[var(--app-text-85)] hover:bg-[var(--app-hover)]"
                >
                  {label}
                  <span className="text-[var(--app-text-45)]">×</span>
                </button>
              );
            })
          )}
        </div>
      );
    }

    return (
      <AppModal
        open={showFiltersModal}
        onClose={() => setShowFiltersModal(false)}
        size="lg"
        position="center"
        zIndexClass="z-[400]"
        fullScreenOnMobile={true}
      >
        <div className="h-full max-h-full flex w-full flex-col gap-0 overflow-hidden">
          {/* Header: MINIMALISTA igual calendário grade (mês/ano + setas + X) */}
          <div className="flex shrink-0 items-center justify-between gap-3 px-5 pt-5 pb-4 border-b border-[var(--app-border)]">
            <div className="flex items-center gap-3 min-w-0">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[rgba(234,88,12,0.20)] bg-[rgba(234,88,12,0.08)] text-[#9a3412]">
                <Users className="h-5 w-5" strokeWidth={2} />
              </div>
              <div className="min-w-0">
                <h3 className="truncate text-[17px] font-bold leading-tight text-[var(--app-text-95)]">
                  Filtros avançados
                </h3>
                <div className="mt-0.5 text-[12px] text-[var(--app-text-55)]">
                  Filtre a lista por status, etapa, localização e data.
                </div>
              </div>
            </div>
            {/* X (close): IGUAL botão X do calendário — h-11 w-11 rounded-full simples, sem sombra.
                ================================================================
                REGRAS OBRIGATÓRIAS — NÃO ALTERAR:
                 (1) ESTE X É APENAS FECHAR. NÃO LIMPA NENHUM FILTRO.
                     - NÃO toca nos 9 campos do filtro avançado (eles
                       permanecem como estavam no activeFilters / draftFilters).
                     - NÃO toca em createdFrom / createdTo do calendário de
                       cadastro (permanece INTACTO — esse era o bug!).
                     - NÃO toca em booking*.

                 (2) O ÚNICO botão que LIMPA os filtros avançados é o botão
                     "Limpar" no RODAPÉ do modal. Aplicar vazio também limpa.

                 (3) O draftFilters NÃO É apagado para o caso do usuário reabrir
                     o modal logo depois — ele continua enxergando os campos
                     selecionados da última vez que abriu (antes de fechar).
                ================================================================ */}
            <button
              type="button"
              onClick={() => {
                // SÓ FECHA. NEM TOCA em activeFilters, em createdFrom/To,
                // nem em nenhum campo. Zero side effects.
                setShowFiltersModal(false);
              }}
              aria-label="Fechar"
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] text-[var(--app-text-60)] hover:bg-[var(--app-hover)] hover:text-[var(--app-text-90)] transition-colors"
            >
              <X className="h-5 w-5" strokeWidth={2} />
            </button>
          </div>

          {/* Conteudo filtros: MINIMALISTA — 2 grupos visuais, espaçamento uniforme, sem fundos desnecessários */}
          <div className="flex flex-1 min-h-0 w-full flex-col gap-6 overflow-y-auto overscroll-contain px-5 pt-4 pb-3">
            {Array.from(quickGroups.entries()).map(([groupName, opts]) => {
              return (
                <div key={String(groupName)} className="flex flex-col gap-3">
                  <div className="text-[11px] font-bold uppercase tracking-[0.1em] text-[var(--app-text-55)] pl-0.5">
                    {String(groupName)}
                  </div>
                  <div className="flex flex-col gap-1.5">
                    {opts.map((o) => {
                      const sel = quickSelected === o.id;
                      return (
                        <button
                          key={o.id}
                          type="button"
                          onClick={() => toggleQuickStatus(o.id)}
                          className={[
                            "flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-[13px] font-medium text-left transition-colors",
                            sel
                              ? "border-[rgba(234,88,12,0.35)] bg-[rgba(234,88,12,0.08)] text-[#9a3412]"
                              : "border-[var(--app-border)] bg-[var(--app-solid-surface)] text-[var(--app-text-85)] hover:bg-[var(--app-hover)]",
                          ].join(" ")}
                        >
                          <span className="min-w-0 truncate">{o.label}</span>
                          {sel ? <CheckCircle2 className="h-4 w-4 shrink-0 text-[#ea580c]" /> : null}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Rodapé: MINIMALISTA igual calendário — separador simples, botões quadrados sem sombra nem gradiente */}
          <div className="flex shrink-0 flex-col gap-0 border-t border-[var(--app-border)] px-5 pt-4 pb-5">
            {/* Linha 1: resultado filtrado (simples) */}
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="text-[12px] text-[var(--app-text-55)]">
                Resultado filtrado:{" "}
                <strong className="text-[var(--app-text-85)] font-semibold tabular-nums">
                  {liveFilteredCount}
                </strong>{" "}
                {liveFilteredCount === 1 ? "registro" : "registros"}
              </div>
            </div>
            {/* Linha 2: Ações — 2 botões minimalistas, mobile full-width empilhados (aplicar primeiro embaixo, limpar em cima = mobile layout natural) */}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end w-full sm:w-auto self-end sm:self-auto">
              {/* Limpar (secundário minimalista — IGUAL botão X do header do calendário).
                  ================================================================
                  REGRAS OBRIGATÓRIAS — NÃO ALTERAR:
                   (1) TOCA SÓ NA SUA ÁREA: NUNCA apaga createdFrom/createdTo
                       (período de cadastro do calendário).
                   (2) Limpa APENAS: os 9 campos do filtro avançado via
                       EMPTY_ADVANCED_FILTERS.
                   (3) Limpa também booking* (filtro "Ver" do modal programação),
                       pois o usuário quer limpar e recomeçar.
                   (4) Se após limpar NÃO EXISTIR FILTRO ATIVO NENHUM (tudo
                       vazio), volta a URL para /app/atendimento (sem query).
                  ================================================================ */}
              <button
                type="button"
                onClick={() => {
                  // ================================================================
                  // BOTÃO "Limpar" DO RODAPÉ DO MODAL DE FILTROS AVANÇADOS.
                  // REGRA NOVA DO USUÁRIO: NÃO DEPENDE MAIS DE "Aplicar".
                  // A limpeza é APLICADA IMEDIATAMENTE — ao clicar em Limpar,
                  // a lista atualiza NA HORA, o draft também é limpo e o
                  // modal fecha.
                  //
                  // AÇÕES:
                  //   (1) Limpa SÓ OS 9 CAMPOS do filtro avançado (suas áreas)
                  //       + Limpa booking* (filtro "Ver" do modal programação).
                  //   (2) PRESERVA createdFrom/createdTo (período de cadastro
                  //       selecionado no calendário header) — com GARANTIA
                  //       REDUNDANTE de reassinatura.
                  //   (3) Limpa draftFilters também (estado visual do modal,
                  //       caso reabra os toggles/selects estão limpos).
                  //   (4) Fecha o modal imediatamente após o clique.
                  //   (5) Se após a limpeza NÃO HOUVER NENHUM filtro ativo
                  //       em NENHUMA área (nem created, nem booking, nem 9
                  //       avançados) → volta URL para /app/atendimento.
                  // ================================================================
                  setActiveFilters((prev) => {
                    const next: LeadFilters = {
                      ...prev,
                      ...EMPTY_ADVANCED_FILTERS,
                      bookingDateFrom: "",
                      bookingDateTo: "",
                      bookingProfessorName: "",
                      bookingPhone: "",
                      bookingPhoneDigits: "",
                      bookingPN: false,
                      bookingLeadIds: [],
                    };
                    next.createdFrom = prev.createdFrom;
                    next.createdTo = prev.createdTo;
                    next.quickStatusList = [];
                    next.statusList = [];
                    next.stageList = [];
                    next.countries = [];
                    next.states = [];
                    next.onlyWithUnread = false;
                    next.onlyWithPhone = false;
                    next.onlyWithEmail = false;
                    next.onlyWithScheduledClass = false;
                    next.onlyWithContract = false;
                    next.bookingLeadIds = [];
                    if (!hasAnyFilterActive(next)) {
                      router.replace("/app/atendimento", { scroll: false });
                    }
                    return next;
                  });
                  // Reseta também o estado visual DRAFT do modal (campos internos)
                  // para quando reabrir não ficar nenhum toggle marcado residual.
                  setDraftFilters({
                    ...EMPTY_FILTERS,
                    quickStatusList: [],
                    statusList: [],
                    stageList: [],
                    countries: [],
                    states: [],
                    onlyWithUnread: false,
                    onlyWithPhone: false,
                    onlyWithEmail: false,
                    onlyWithScheduledClass: false,
                    onlyWithContract: false,
                    bookingDateFrom: "",
                    bookingDateTo: "",
                    bookingProfessorName: "",
                    bookingPhone: "",
                    bookingPhoneDigits: "",
                    bookingPN: false,
                    bookingLeadIds: [],
                    createdFrom: "",
                    createdTo: "",
                  });
                  // Fecha o modal IMEDIATAMENTE — limpar já é aplicado, não
                  // precisa permanecer aberto (equivalente a clicar em Aplicar
                  // com todos os campos limpos).
                  setShowFiltersModal(false);
                }}
                className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-4 text-[13px] font-semibold text-[var(--app-text-80)] hover:bg-[var(--app-hover)] hover:text-[var(--app-text-95)] transition-colors w-full sm:w-auto"
              >
                Limpar
              </button>
              {/* Aplicar (primário — IGUAL tom do botão Atualizar/Adicionar no header da lista: LARANJA simples).
                  ================================================================
                  REGRAS OBRIGATÓRIAS — NÃO ALTERAR:
                   (1) TOCA SÓ NA SUA ÁREA: NUNCA altera createdFrom/createdTo do
                       calendário de cadastro (valor vem de `prev`).
                   (2) Aplica APENAS: os 9 campos do filtro avançado vindos do
                       draft (pickAdvancedOnly + mergeAdvancedOnly).
                   (3) Limpa também booking* (filtro "Ver" do modal programação),
                       pois o usuário AGORA quer usar o filtro avançado e não
                       mais os ids específicos do clique "Ver" anterior.
                   (4) Se após aplicar NÃO EXISTIR FILTRO ATIVO NENHUM (tudo
                       vazio), volta a URL para /app/atendimento (sem query).
                  ================================================================ */}
              <button
                type="button"
                onClick={() => {
                  setActiveFilters((prev) => {
                    // 1. Pega SÓ os 9 campos avançados do draft (ignora createdFrom/To etc).
                    const advFromDraft = pickAdvancedOnly(draftFilters);
                    // 2. Mescla SÓ esses 9 no active. Preserva createdFrom/createdTo.
                    let next: LeadFilters = mergeAdvancedOnly(prev, advFromDraft);
                    // 3. Limpa booking* (filtro de aula do botão Ver anterior).
                    (next as any).bookingDateFrom = "";
                    (next as any).bookingDateTo = "";
                    (next as any).bookingProfessorName = "";
                    (next as any).bookingPhone = "";
                    (next as any).bookingPN = false;
                    (next as any).bookingLeadIds = [];
                    // ---------- GARANTIA REDUNDANTE de INDEPENDÊNCIA ----------
                    // createdFrom/createdTo do calendário de cadastro são COPIADOS
                    // EXPLICITAMENTE de prev → NÃO sofrem alteração.
                    next.createdFrom = prev.createdFrom;
                    next.createdTo = prev.createdTo;
                    // ---------------------------------------------------------
                    // Se NÃO HOUVER NENHUM filtro ativo, volta URL para a base
                    // /app/atendimento (remover query params sujos).
                    if (!hasAnyFilterActive(next)) {
                      router.replace("/app/atendimento", { scroll: false });
                    }
                    return next;
                  });
                  setShowFiltersModal(false);
                }}
                className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl border border-transparent bg-[#ea580c] px-5 text-[13px] font-semibold hover:bg-[#c2410c] active:bg-[#9a3412] transition-colors w-full sm:w-auto"
                style={{ color: "#ffffff" }}
              >
                Aplicar
              </button>
            </div>
          </div>
        </div>
      </AppModal>
    );
  }

  return (
    <div className="flex h-auto w-full min-h-full min-h-0 min-w-0 flex-col gap-4 overflow-visible min-[1201px]:h-full min-[1201px]:overflow-hidden">
      <div className="flex min-h-0 min-w-0 h-auto w-full min-h-full flex-col gap-4 min-[1201px]:flex-row min-[1201px]:h-full min-[1201px]:overflow-hidden overflow-visible">
        {/* ========================================================= */}
        {/* COLUNA ESQUERDA: Lista de Registros (sidebar fixa) */}
        {/* ========================================================= */}
        <aside className="flex h-auto w-full min-h-0 min-w-0 shrink-0 min-[1201px]:w-[360px] min-[1201px]:h-full min-[1201px]:min-h-0 flex-col overflow-visible min-[1201px]:overflow-hidden rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] shadow-none max-[1200px]:h-[calc(100dvh-43px)] max-[1200px]:min-h-[calc(100dvh-43px)] max-[1200px]:max-h-[calc(100dvh-43px)] max-[1200px]:overflow-hidden">
          {/* Header: Apenas ícones (otimizar espaço) — Atualizar | Métricas | Adicionar | Bot Experimental */}
          <div className="flex shrink-0 items-center justify-start gap-2 px-5 pt-5 min-w-0 overflow-x-auto overflow-y-visible overscroll-contain">
            <button
              type="button"
              onClick={() => void handleRefresh()}
              disabled={refreshing || loading}
              aria-label="Atualizar lista"
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] text-[var(--app-text-75)] hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-60 shadow-none"
            >
              <RefreshCw className={`h-5 w-5 ${refreshing ? "animate-spin" : ""}`} strokeWidth={1.75} />
            </button>
            {/* DATA DE CADASTRO no header (acesso direto, nao precisa abrir filtros) - botão pequeno redondo IGUAL OS OUTROS ali (Refresh, SlidersHorizontal etc) */}
            <div className="">
              <AppDateRangePicker
                placeholder="Selecione o período de cadastro..."
                value={{
                  from: (activeFilters.createdFrom ?? null) as string | null,
                  to: (activeFilters.createdTo ?? null) as string | null,
                }}
                onChange={(next: AppDateRange) => {
                  setActiveFilters((p) => {
                    // ================================================================
                    // X / onCHANGE do CALENDÁRIO DE PERÍODO DE CADASTRO (icone calendário header).
                    // REGRAS OBRIGATÓRIAS — NÃO ALTERAR:
                    //
                    //  (1) TOCA SÓ NA SUA ÁREA: este handler NUNCA apaga, altera ou
                    //      interfere nos 9 campos do FILTRO AVANÇADO (statusList,
                    //      stageList, countries, states, onlyWithX). Eles permanecem
                    //      EXATAMENTE como estavam em `p` (estado anterior).
                    //
                    //  (2) Limpa APENAS: createdFrom / createdTo quando o X do
                    //      calendário dispara onChange({ from: null, to: null }).
                    //      Para clique normal em datas, atualiza createdFrom/To.
                    //
                    //  (3) Limpa também booking* (filtro "Ver" do modal programação),
                    //      pois o usuário agora EXPRESSAMENTE quer filtrar por
                    //      período de cadastro, não mais por ids específicos do
                    //      clique "Ver" anterior. booking* NUNCA deve ter prioridade
                    //      sobre uma ação EXPLÍCITA do usuário em um dos filtros.
                    //
                    //  (4) Se após a mudança NÃO EXISTIR FILTRO ATIVO NENHUM (tudo
                    //      vazio), volta URL para /app/atendimento (sem query).
                    // ================================================================
                    const nextRaw: any = {
                      ...p,
                      createdFrom: next.from ?? "",
                      createdTo: next.to ?? "",
                    };

                    // ---------- GARANTIA REDUNDANTE de INDEPENDÊNCIA ----------
                    // Reatribui EXPLICITAMENTE os 9 campos do filtro avançado com
                    // o valor de `p` (antes da alteração). Mesmo que alguém um dia
                    // coloque algo acima acidentalmente, esta linha impede que os
                    // filtros avançados sejam apagados ao interagir com o calendário.
                    for (const k of ADVANCED_FILTER_KEYS) nextRaw[k] = (p as any)[k];
                    // ---------------------------------------------------------

                    // Limpa todo filtro de aula herdado do botão Ver do modal programação
                    nextRaw.bookingDateFrom = "";
                    nextRaw.bookingDateTo = "";
                    nextRaw.bookingProfessorName = "";
                    nextRaw.bookingPhone = "";
                    nextRaw.bookingPN = false;
                    nextRaw.bookingLeadIds = [];

                    // NÃO navega. Apenas o botão "Aplicar" do filtro avançado pode
                    // voltar a URL para /app/atendimento. Interação com o calendário
                    // de cadastro só atualiza estado, sem tocar na URL.
                    return nextRaw;
                  });
                }}
                showLabel={false}
                size="icon"
                iconActive="auto"
                onClearButtonClick={() => {
                  // ================================================================
                  // BOTÃO "Limpar" DENTRO DO POPOVER DO CALENDÁRIO DE CADASTRO
                  // (ao lado direito da seta "mês anterior").
                  //
                  // AÇÃO OBRIGATÓRIA DO USUÁRIO:
                  //  (1) Limpar TODO o histórico e filtros relacionados à busca por
                  //      período de cadastro. (Isso já foi feito no onChange({from:null,
                  //      to:null}) do botão Limpar do AppDateRangePicker, que chama o
                  //      handler onChange acima setando createdFrom/To vazios e limpando
                  //      booking*.)
                  //
                  //  (2) Voltar a URL para o estado PADRÃO, sem query params, sem
                  //      filtros, sem informações da busca anterior:
                  //      → https://www.autobot.business/app/atendimento
                  //
                  // OBS: a sequencia de disparos no onclick do botao Limpar dentro
                  // do AppDateRangePicker e':
                  //   onChange({from:null,to:null})  → limpa created + booking*
                  //   setOpen(false)                 → fecha popover
                  //   onClearButtonClick()           → (AQUI) router.replace
                  // Por isso NAO precisamos tocar em setActiveFilters aqui de novo,
                  // o onChange acima ja cuidou de tudo e manteve 9 campos avançados
                  // intactos, com garantia redundante for (k of ADVANCED_FILTER_KEYS).
                  // ================================================================
                  router.replace("/app/atendimento", { scroll: false });
                }}
              />
            </div>
            <button
              type="button"
              onClick={() => setCreateLeadOpen(true)}
              disabled={loading}
              aria-label="Adicionar registro"
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] text-[var(--app-text-85)] hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-60 shadow-none"
            >
              <Plus className="h-5 w-5" strokeWidth={1.75} />
            </button>
            <button
              type="button"
              onClick={() => setShowColorLegendModal(true)}
              aria-label="Legenda das cores dos avatares"
              title="Legenda das cores dos avatares"
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] text-[var(--app-text-75)] hover:bg-[var(--app-hover)] shadow-none"
            >
              <Palette className="h-5 w-5" strokeWidth={1.75} />
            </button>
            <div className="relative shrink-0">
              <button
                type="button"
                aria-label="Configurar aulas experimentais em grupo"
                disabled={experimentalGroupSettingsLoading || loading}
                onClick={() => void handleOpenExperimentalGroupSettings()}
                className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] text-[var(--app-text-75)] transition-all hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-60"
              >
                <Users className="h-5 w-5" strokeWidth={1.75} />
              </button>
            </div>
            <div className="relative shrink-0">
              <button
                type="button"
                aria-label="Alternar bot de agendamento experimental"
                aria-pressed={!botExperimentalDisabled}
                disabled={botExperimentalLoading || loading}
                onClick={() => void handleToggleBotExperimental()}
                className={[
                  "inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border transition-all shadow-none disabled:cursor-not-allowed disabled:opacity-60",
                  botExperimentalDisabled
                    ? "border-[var(--app-border)] bg-[var(--app-solid-surface)] text-[var(--app-text-75)] hover:bg-[var(--app-hover)]"
                    : "border-emerald-500/35 bg-emerald-500/15 text-emerald-700 hover:bg-emerald-500/20",
                ].join(" ")}
              >
                <Bot className="h-5 w-5" strokeWidth={1.75} />
              </button>
            </div>
          </div>

          {/* Busca */}
          <div className="mt-4 pl-3 pr-5 shrink-0">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--app-text-45)]" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Pesquise por nome ou telefone..."
                className="w-full !bg-white rounded-xl border border-[var(--app-border)] pl-7 pr-4 py-2.5 text-[14px] text-left text-[var(--app-text-85)] placeholder:text-left placeholder:text-[var(--app-text-45)] focus:border-[var(--app-accent-color)]/35 focus:ring-0 outline-none"
              />
            </div>
          </div>

          {/* Lista Leads (scroll INTERNO em desktop e mobile — header/busca ficam FIXOS no topo) */}
          <div className="mt-4 flex-1 min-h-0 overflow-y-auto scrollbar-hide max-[1200px]:overflow-y-auto pb-5 min-[1201px]:pb-5">
            <div className="flex flex-col divide-y divide-[var(--app-border)]">
              {loading ? (
                <div className="px-5 py-10 text-center text-[13px] text-[var(--app-text-55)]">
                  Carregando registros...
                </div>
              ) : filteredLeads.length === 0 ? (
                <div className="px-5 py-10 text-center text-[13px] text-[var(--app-text-55)]">
                  {searchQuery.trim() ? "Nenhum registro encontrado na busca." : "Nenhum registro ainda."}
                </div>
              ) : (
                <>
                  {pagedFilteredLeads.map((lead) => {
                    const isSelected = lead.id === selectedLeadId;
                    const meta = buildExperimentalMetaForList(lead);
                    const hasGroupAssigned = isLeadAssignedToAnyGroup(lead);
                    return (
                      <button
                        key={lead.id}
                        type="button"
                        onClick={() => {
                          explicitSelectLockRef.current = false;
                          suppressAutoSelectUntilRef.current = 0;
                          setSelectedLeadId(lead.id);
                          if (isMobileViewport) setShowMobileLeadModal(true);
                        }}
                        className={[
                          "group flex w-full items-start gap-3 px-5 py-4 text-left transition-colors",
                          isSelected
                            ? "bg-[rgba(234,88,12,0.14)]"
                            : "hover:bg-[var(--app-hover)]",
                        ].join(" ")}
                      >
                        <div
                          className={getAvatarColorClassesForLead(lead, { size: "small", isSelected })}
                        >
                          {buildInitials(lead.full_name)}
                        </div>

                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[15px] font-semibold leading-tight !text-[var(--app-text-85)]">
                            {lead.full_name?.trim() || "Sem nome"}
                          </div>
                          <div
                            className={[
                              "mt-1 truncate text-[12px] font-medium",
                              meta.tone === "success"
                                ? "text-emerald-700"
                                : meta.tone === "warning"
                                ? "text-[#9a3412]"
                                : "text-[var(--app-text-60)]",
                            ].join(" ")}
                          >
                            {meta.label}
                          </div>
                          <div className="mt-1 text-[12px] font-medium text-[var(--app-text-55)]">
                            Criado em: {formatAtendimentoDateTime(lead.created_at)}
                          </div>
                        </div>

                        <div className="mt-0.5 flex shrink-0 flex-col items-end justify-between self-stretch">
                          <ChevronRight
                            className={[
                              "mt-1 h-4 w-4 shrink-0 transition-colors",
                              isSelected ? "text-[#9a3412]" : "text-[var(--app-text-45)] group-hover:text-[var(--app-text-70)]",
                            ].join(" ")}
                          />
                          {hasGroupAssigned ? (
                            <div
                              aria-hidden="true"
                              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[var(--app-border)]/70 bg-[var(--app-solid-surface)]/80 text-[var(--app-text-60)] transition-all"
                              title="Registro vinculado a uma turma em grupo"
                            >
                              <Users className="h-4 w-4" />
                            </div>
                          ) : null}
                        </div>
                      </button>
                    );
                  })}
                </>
              )}
            </div>
          </div>
          {totalPages > 1 ? (
            <div className="flex shrink-0 items-center justify-center gap-2 px-4 pt-3 pb-3 border-t border-[var(--app-border)] bg-[var(--app-solid-surface-2)]/45 sm:px-5 sm:pt-3.5 sm:pb-3.5">
              <div className="flex shrink-0 items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => setLeadListPage((p) => Math.max(1, p - 1))}
                  disabled={safePage <= 1}
                  className="inline-flex h-9 items-center gap-1 rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] pl-2.5 pr-3 text-[12px] font-semibold text-[var(--app-text-80)] hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-50"
                  aria-label="Página anterior"
                >
                  <ChevronLeft className="h-4 w-4" />
                  <span className="hidden sm:inline">Anterior</span>
                </button>
                <div className="inline-flex flex-wrap items-center gap-1 rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-1.5 py-1">
                  {(() => {
                    const out: (number | "dots")[] = [];
                    const add = (n: number | "dots") => out.push(n);
                    const has = (n: number) => out.includes(n as any);
                    const cur = safePage;
                    const N = totalPages;
                    add(1);
                    if (N === 2) add(2);
                    if (N >= 3) {
                      if (cur - 1 > 1) add("dots");
                      const left = Math.max(2, cur);
                      const right = Math.min(N - 1, cur);
                      for (let p = left; p <= right; p++) add(p);
                      if (N - cur > 1) add("dots");
                      if (!has(N)) add(N);
                    }
                    return out.map((x, idx) => {
                      if (x === "dots") {
                        return (
                          <span
                            key={`dot-${idx}`}
                            className="px-1 text-[11px] font-bold text-[var(--app-text-40)] tabular-nums"
                          >
                            ···
                          </span>
                        );
                      }
                      const p = x as number;
                      const isCur = p === safePage;
                      return (
                        <button
                          key={p}
                          type="button"
                          onClick={() => setLeadListPage(p)}
                          disabled={isCur}
                          className={
                            "inline-flex h-7 min-w-[28px] items-center justify-center rounded-full px-2 text-[12px] font-bold tabular-nums transition-colors " +
                            (isCur
                              ? "!bg-[#ea580c] !text-white shadow-[0_1px_2px_rgba(234,88,12,0.25)] disabled:opacity-100"
                              : "text-[var(--app-text-70)] hover:bg-[var(--app-hover)] hover:text-[var(--app-text-90)]")
                          }
                          aria-label={`Página ${p}`}
                        >
                          {p}
                        </button>
                      );
                    });
                  })()}
                </div>
                <button
                  type="button"
                  onClick={() => setLeadListPage((p) => Math.min(totalPages, p + 1))}
                  disabled={safePage >= totalPages}
                  className="inline-flex h-9 items-center gap-1 rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] pl-3 pr-2.5 text-[12px] font-semibold text-[var(--app-text-80)] hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-50"
                  aria-label="Próxima página"
                >
                  <span className="hidden sm:inline">Próxima</span>
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          ) : null}
        </aside>

        {/* ========================================================= */}
        {/* COLUNA DIREITA: Detalhe do Lead selecionado */}
        {/* ========================================================= */}
        {/* AVISO: Section SÓ é visível em DESKTOP (min-[1201px])! Em telas menores (mobile), */}
        {/* o usuário clica no item da lista → ABRE MODAL (abaixo, AppMobileLeadDetailModal) */}
        <section className="hidden min-[1201px]:flex h-auto w-full min-h-0 min-w-0 flex-1 flex-col overflow-visible min-[1201px]:h-full min-[1201px]:min-h-0 min-[1201px]:overflow-hidden rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] shadow-none mb-4 min-[1201px]:mb-0 overflow-hidden h-full max-h-full">
          {(() => {
            if (!selectedLead) {
              return (
                <div className="flex min-h-[420px] w-full items-center justify-center min-[1201px]:h-full">
                  <div className="text-center px-6 max-w-md">
                    <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[rgba(234,88,12,0.15)]">
                      <UserRound className="h-6 w-6 text-[#9a3412]" />
                    </div>
                    <h3 className="mt-4 text-lg font-bold text-[var(--app-text-85)]">
                      Selecione um registro
                    </h3>
                    <p className="mt-2 text-[13px] text-[var(--app-text-60)]">
                      Clique em qualquer registro ao lado para ver os detalhes, agendamentos, link de matrícula e mais.
                    </p>
                  </div>
                </div>
              );
            }
            const sl = selectedLead;
            const statusMeta = buildRecurringMetaForVisaoGeral(sl);
            const expMeta = buildExperimentalMetaForList(sl);
            return (
              <>
                {/* HEADER DO LEAD (Avatar + Nome + Telefone + Botoes) — FIXO (shrink-0, nunca some!) */}
                <div className="flex shrink-0 flex-col gap-4 px-5 pt-5 sm:px-6 sm:pt-6">
                  {/* MOBILE (< sm): X no CANTO SUPERIOR DIREITO (layout centralizado) */}
                  <div className="flex sm:hidden shrink-0 items-start justify-end">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedLeadId(null);
                      }}
                      className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] text-[var(--app-text-70)] hover:bg-[var(--app-hover)]"
                      aria-label="Fechar"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>

                  {/* MOBILE (< sm): CONTEÚDO CENTRALIZADO. DESKTOP (sm+): layout lateral original */}
                  <div className="flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between">
                    <div className="flex flex-col items-center gap-4 text-center min-w-0 sm:flex-row sm:items-start sm:justify-start sm:text-left">
                      <div className={getAvatarColorClassesForLead(sl, { size: "big", isSelected: true })}>
                        {buildInitials(sl.full_name)}
                      </div>

                      <div className="min-w-0 flex-1 w-full">
                        <h2 className="truncate text-[20px] font-bold leading-tight text-[var(--app-text-85)] sm:text-[22px]">
                          {sl.full_name?.trim() || "Sem nome"}
                        </h2>
                        <div className="mt-2 flex flex-col items-center justify-center gap-2 sm:flex-row sm:items-center sm:justify-start sm:flex-wrap">
                          <span className="truncate text-[13px] font-semibold text-[var(--app-text-80)] sm:text-[14px]">
                            📞 {sl.phone?.trim() ? applyPhoneMask(sl.phone) : "Sem telefone"}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleCopyPhone(sl)}
                            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-3 text-[11px] font-semibold text-[var(--app-text-70)] hover:bg-[var(--app-hover)]"
                          >
                            <Copy className="h-3.5 w-3.5" />
                            Copiar
                          </button>
                        </div>
                        <div className="mt-1 text-[13px] font-medium text-[var(--app-text-60)] sm:text-[14px] sm:font-semibold">
                          Criado em: {formatAtendimentoDateTime(sl.created_at)}
                        </div>
                        {(() => {
                          const stepRaw = Number((sl as any)?.recurring_registration_step ?? NaN);
                          const hasStep = Number.isFinite(stepRaw) && stepRaw >= 1;
                          const hasPass =
                            Boolean((sl as any)?.recurring_registration_password) ||
                            Boolean(String((sl as any)?.signup_password_raw_temp ?? "").trim());
                          const payRaw = String((sl as any)?.recurring_payment_status ?? (sl as any)?.payment_status ?? "").trim().toLowerCase();
                          const fsRaw = String((sl as any)?.funnel_stage ?? "").trim().toLowerCase();
                          const sRaw = String((sl as any)?.status ?? "").trim().toLowerCase();
                          const payConfirmedGlobal =
                            payRaw === "confirmado" ||
                            payRaw === "pago" ||
                            payRaw === "aprovado" ||
                            payRaw === "confirmada" ||
                            payRaw === "matricula_confirmada" ||
                            fsRaw === "pagamento_confirmado" ||
                            sRaw === "pagamento_confirmado" ||
                            sRaw === "matriculado" ||
                            sRaw === "aluno" ||
                            fsRaw === "contrato_assinado" ||
                            sRaw === "contrato_assinado" ||
                            Boolean((sl as any)?.enrollment_number);
                          const recurringTrulyStarted = hasStep || hasPass || payConfirmedGlobal;
                          if (!recurringTrulyStarted) return null;
                          const enrollment = String((sl as any)?.enrollment_number ?? "").trim();
                          if (!enrollment) return null;
                          return (
                            <div className="mt-3 inline-flex w-max max-w-full items-center gap-1.5 rounded-full border border-[#2563eb]/30 bg-[rgba(37,99,235,0.08)] px-3 py-1 text-[12px] font-bold text-[#1e3a8a] sm:text-[13px]">
                              <FileText className="h-3.5 w-3.5 shrink-0" strokeWidth={2.25} />
                              <span className="truncate">Matrícula nº {enrollment}</span>
                              <button
                                type="button"
                                onClick={() => void handleCopyEnrollmentNumber(sl)}
                                className="inline-flex h-5 shrink-0 items-center justify-center rounded-full border border-[#2563eb]/25 bg-white/60 px-2 text-[10px] font-bold uppercase tracking-wide text-[#1d4ed8] transition hover:bg-white/80"
                                title="Copiar matrícula"
                              >
                                Copiar
                              </button>
                            </div>
                          );
                        })()}
                      </div>
                    </div>

                    {/* MOBILE (< sm): botões Editar/Excluir OCUPAM TUDO centralizados lado a lado (X já tá no topo direito!) */}
                    {/* DESKTOP (sm+): 3 botões Editar/Excluir/X lado a lado normal */}
                    <div className="flex w-full shrink-0 items-center justify-center gap-2 sm:justify-end overflow-x-auto overflow-y-visible overscroll-contain sm:w-auto sm:overflow-visible">
                      {(() => {
                        const groupCardState = deriveExperimentalGroupCardState({
                          lead: sl,
                          settingsEnabled: Boolean(experimentalGroupSettings?.enabled),
                        });
                        const isStudentLead = isLeadMatriculaConcluida(sl);
                        const groupShortcutLocked = groupCardState.disabled;
                        return (
                          <button
                            type="button"
                            aria-label="Selecionar aula em grupo"
                            aria-pressed={isLeadMarkedForExperimentalGroup(sl)}
                            onClick={() => {
                              if (groupShortcutLocked) return;
                              void handleOpenExperimentalGroupModal(sl);
                            }}
                            disabled={groupShortcutLocked}
                            className={[
                              "inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border transition-all shadow-none disabled:cursor-not-allowed disabled:opacity-60",
                              groupShortcutLocked
                                ? "border-[var(--app-border)] bg-[var(--app-solid-surface)] text-[var(--app-text-45)]"
                                : isLeadMarkedForExperimentalGroup(sl)
                                  ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-700 hover:bg-emerald-500/20"
                                  : "border-[var(--app-border)] bg-[var(--app-solid-surface)] text-[var(--app-text-75)] hover:bg-[var(--app-hover)]",
                            ].join(" ")}
                            title={
                              groupShortcutLocked
                                ? groupCardState.disabled
                                  ? groupCardState.reasons[0] ?? "Turma em grupo indisponível."
                                  : "Esse registro já possui aula experimental agendada."
                                : isStudentLead
                                  ? "Selecionar este aluno para turma recorrente em grupo"
                                  : "Selecionar este registro para aula experimental em grupo"
                            }
                          >
                            <Users className="h-5 w-5" strokeWidth={1.75} />
                          </button>
                        );
                      })()}
                      <button
                        type="button"
                        onClick={() => handleOpenEditSelected()}
                        className="inline-flex h-10 shrink-0 flex-1 sm:flex-none items-center justify-center gap-2 rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-4 text-[13px] font-semibold text-[var(--app-text-85)] hover:bg-[var(--app-hover)] sm:flex-none"
                      >
                        <Pencil className="h-4 w-4" />
                        Editar
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteSelected()}
                        disabled={deletingSelectedLoading}
                        className="inline-flex h-10 shrink-0 flex-1 sm:flex-none items-center justify-center gap-2 rounded-full transition-all bg-[var(--app-btn-primary-bg)] !text-[var(--app-btn-primary-fg)] shadow-none px-4 text-[13px] font-semibold disabled:opacity-60"
                        aria-label="Excluir"
                      >
                        <Trash2 className="h-4 w-4" />
                        Excluir
                      </button>
                      {/* X só visível em DESKTOP (sm+). No mobile já tá no topo direito! */}
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedLeadId(null);
                        }}
                        className="hidden sm:inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] text-[var(--app-text-70)] hover:bg-[var(--app-hover)]"
                        aria-label="Fechar"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                </div>

                {/* TABS — FIXAS (shrink-0, abaixo do header, sempre fixo) */}
                {/*
                    MOBILE (< sm): SEGMENTED CONTROL (pills com 4 abas lado a lado / grid-cols-4),
                    SEM setas, SEM overlap, SEM overflow-x — bonito, centralizado, responsivo.
                    DESKTOP (sm+): scroll horizontal com setas laranjas overlap (mantém anterior).
                */}
                <div className="mt-6 border-b border-[var(--app-border)] shrink-0 relative px-4 py-3 sm:px-0 sm:py-0">
                  {/* MOBILE (< sm): segmented control SÓ ÍCONES (sem label, economiza espaço) */}
                  <div className="flex sm:hidden w-full items-center gap-1.5 rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] p-1.5">
                    {LEAD_DETAILS_TABS.map((tab) => {
                      const isActive = tab.id === activeTab;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => setActiveTab(tab.id)}
                          className={[
                            "group inline-flex min-h-[40px] min-w-0 flex-1 shrink-0 items-center justify-center rounded-xl transition-all",
                            isActive
                              ? "bg-[var(--app-solid-surface)] text-[#9a3412] shadow-sm ring-1 ring-[var(--app-border)]"
                              : "bg-transparent text-[var(--app-text-60)] hover:text-[var(--app-text-85)]",
                          ].join(" ")}
                          title={tab.label}
                          aria-label={tab.label}
                        >
                          <span className="shrink-0">{tab.icon}</span>
                        </button>
                      );
                    })}
                  </div>

                  {/* DESKTOP (sm+): setas overlap + scroll horizontal */}
                  <div className="hidden sm:block">
                    {desktopTabsCanLeft ? (
                      <button
                        type="button"
                        onClick={() => scrollTabsBy(tabsScrollDesktopRef.current, -1, setDesktopTabsCanLeft, setDesktopTabsCanRight)}
                        className="absolute left-0 top-1/2 z-10 inline-flex h-10 w-10 -translate-y-1/2 shrink-0 items-center justify-center rounded-full transition-all bg-[var(--app-btn-primary-bg)] !text-[var(--app-btn-primary-fg)] shadow-none shadow-[0_0_0_6px_var(--app-solid-surface)] disabled:opacity-60"
                        aria-label="Tabs anteriores"
                      >
                        <ChevronLeft className="h-4 w-4" />
                      </button>
                    ) : null}
                    {desktopTabsCanRight ? (
                      <button
                        type="button"
                        onClick={() => scrollTabsBy(tabsScrollDesktopRef.current, +1, setDesktopTabsCanLeft, setDesktopTabsCanRight)}
                        className="absolute right-0 top-1/2 z-10 inline-flex h-10 w-10 -translate-y-1/2 shrink-0 items-center justify-center rounded-full transition-all bg-[var(--app-btn-primary-bg)] !text-[var(--app-btn-primary-fg)] shadow-none shadow-[0_0_0_6px_var(--app-solid-surface)] disabled:opacity-60"
                        aria-label="Próximas tabs"
                      >
                        <ChevronRight className="h-4 w-4" />
                      </button>
                    ) : null}
                    <div
                      ref={tabsScrollDesktopRef}
                      onScroll={(e) => updateTabsArrowsState(e.currentTarget as HTMLDivElement, setDesktopTabsCanLeft, setDesktopTabsCanRight)}
                      className="-mb-px flex items-center gap-5 sm:gap-6 overflow-x-auto scrollbar-hide px-6"
                    >
                      {LEAD_DETAILS_TABS.map((tab) => {
                        const isActive = tab.id === activeTab;
                        return (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => setActiveTab(tab.id)}
                            className={[
                              "group inline-flex shrink-0 items-center gap-2 border-b-2 px-1 pb-4 text-[13px] font-semibold transition-colors sm:text-[14px]",
                              isActive
                                ? "border-[#ea580c] !text-[#9a3412]"
                                : "border-transparent text-[var(--app-text-60)] hover:text-[var(--app-text-85)]",
                            ].join(" ")}
                          >
                            {tab.icon}
                            {tab.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* CONTEUDO TABS (scroll INTERNO só em DESKTOP; mobile/modal: scroll natural) */}
                <div className="flex-1 min-h-0 overflow-visible min-[1201px]:overflow-y-auto min-[1201px]:scrollbar-hide px-6 py-6">
                  {/* ============== VISÃO GERAL ============== */}
                  {activeTab === "visao_geral" ? (
                    <div className="grid w-full grid-cols-1 gap-4 xl:grid-cols-2">
                      {/* CARD 1: Informações */}
                      <div className="overflow-hidden rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] p-5 shadow-none">
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-center gap-2">
                            <UserRound className="h-5 w-5 text-[var(--app-text-70)]" />
                            <div className="text-[15px] font-bold text-[var(--app-text-85)]">
                              Informações
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleOpenEditLocationSelected()}
                            className="inline-flex h-9 items-center justify-center gap-2 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-3.5 text-[12px] font-semibold text-[var(--app-text-85)] hover:bg-[var(--app-hover)]"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                            Editar
                          </button>
                        </div>
                        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                          {[
                            { label: "Estado", value: (sl as any).state ?? null },
                            { label: "Cidade", value: (sl as any).city ?? null },
                            { label: "País", value: (sl as any).country ?? null },
                            { label: "Fuso horário", value: deriveLeadEffectiveTimeZone(sl) ?? null },
                          ].map(({ label, value }) => (
                            <div key={label}>
                              <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--app-text-60)]">
                                {label}
                              </div>
                              <div className="mt-1 text-[14px] font-semibold text-[var(--app-text-85)]">
                                {value || "-"}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>

                      {/* CARD 2: Link de Matrícula OU Painel do aluno */}
                      {(() => {
                        const concl = isLeadMatriculaConcluida(sl);
                        const displayUrl = concl ? buildStudentDashboardUrl(sl) : buildRecurringClassUrl(sl);
                        const copyAction = () => {
                          if (concl) {
                            void navigator.clipboard?.writeText(displayUrl).then(() => modalToast.success("Link do painel do aluno copiado.")).catch(() => modalToast.error("Falha ao copiar link."));
                            return;
                          }
                          handleCopyMatriculaLink(sl);
                        };
                        const openAction = () => {
                          if (concl) {
                            window.open(displayUrl, "_blank", "noopener,noreferrer");
                            return;
                          }
                          handleOpenMatriculaLink(sl);
                        };
                        return (
                          <div className="overflow-hidden rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] p-5 shadow-none">
                            <div className="flex items-start justify-between gap-3">
                              <div className="flex items-center gap-2">
                                <ExternalLink className="h-5 w-5 text-[var(--app-text-70)]" />
                                <div className="text-[15px] font-bold text-[var(--app-text-85)]">
                                  {concl ? "Painel do aluno" : "Link de Matrícula"}
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={handleOpenEditSenha}
                                className="inline-flex h-9 items-center justify-center gap-2 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-3.5 text-[12px] font-semibold text-[var(--app-text-85)] hover:bg-[var(--app-hover)]"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                                Editar senha
                              </button>
                            </div>
                            <div className="mt-4">
                              <div className="relative overflow-hidden rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] pr-12">
                                <div className="min-h-[44px] w-full truncate px-4 py-3 text-[13px] font-semibold text-[var(--app-text-85)]">
                                  {displayUrl}
                                </div>
                                <button
                                  type="button"
                                  onClick={copyAction}
                                  className="absolute right-1.5 top-1/2 inline-flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-lg bg-[var(--app-solid-surface)] border border-[var(--app-border)] text-[var(--app-text-75)] hover:bg-[var(--app-hover)]"
                                  aria-label="Copiar link"
                                >
                                  <Copy className="h-4 w-4" />
                                </button>
                              </div>
                            </div>
                            <div className="mt-4 grid grid-cols-2 gap-3">
                              <button
                                type="button"
                                onClick={openAction}
                                className={[
                                  "inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl px-4 text-[13px] font-semibold !text-white shadow-none transition",
                                  concl
                                    ? "bg-sky-600 hover:bg-sky-500"
                                    : "bg-emerald-600 hover:bg-emerald-500",
                                ].join(" ")}
                              >
                                <ExternalLink className="h-4 w-4" />
                                {concl ? "Abrir painel" : "Abrir matrícula"}
                              </button>
                              <button
                                type="button"
                                onClick={copyAction}
                                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-4 text-[13px] font-semibold text-[var(--app-text-85)] hover:bg-[var(--app-hover)]"
                              >
                                <Copy className="h-4 w-4" />
                                {concl ? "Copiar painel" : "Copiar link"}
                              </button>
                            </div>
                          </div>
                        );
                      })()}

                      {/* CARD 3: Status */}
                      <div className="overflow-hidden rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] p-5 shadow-none">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="flex items-center gap-2">
                            <div className="h-5 w-5 text-[var(--app-text-70)]">
                              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5">
                                <path d="M3 3v18h18" />
                                <path d="M7 14l4-4 4 4 5-5" />
                              </svg>
                            </div>
                            <div className="text-[15px] font-bold text-[var(--app-text-85)]">
                              Status
                            </div>
                          </div>
                          {statusMeta?.title === "Falta confirmar pagamento" ? (
                            <button
                              type="button"
                              onClick={() => void handleConfirmPayment(sl)}
                              disabled={confirmingPayment}
                              className="inline-flex h-7 shrink-0 items-center justify-center rounded-full border border-[#2563eb]/30 bg-[rgba(37,99,235,0.12)] px-3 text-[11px] font-bold uppercase tracking-wide text-[#1d4ed8] shadow-none transition hover:bg-[rgba(37,99,235,0.18)] disabled:cursor-not-allowed disabled:opacity-65"
                            >
                              {confirmingPayment ? "Confirmando..." : "Confirmar pagamento"}
                            </button>
                          ) : null}
                        </div>
                        {(() => {
                          // Como o gate de buildRecurringMetaForVisaoGeral hoje é
                          // extremamente restrito, statusMeta === null GARANTIDAMENTE
                          // significa FASE EXPERIMENTAL PURA / leads que nunca avançaram
                          // no link de matricula (step<1 e sem senha recorrente).
                          // Para esses casos, DEVE PERMANECER EXATAMENTE COMO ERA ANTES,
                          // ou seja, VERDE "Dados básicos coletados" (mesmo texto e
                          // mesmas classes de tailwind). Nada das alterações de azul
                          // devem tocar este cenário.
                          if (!statusMeta) {
                            return (
                              <div className="mt-4 rounded-xl border border-emerald-500/35 bg-emerald-500/15 px-4 py-3">
                                <div className="font-semibold text-emerald-800">
                                  Dados básicos coletados
                                </div>
                                <div className="mt-0.5 text-[13px] text-emerald-700/90">
                                  Nenhum passo pendente nessa etapa.
                                </div>
                              </div>
                            );
                          }
                          // Todos os statusMeta retornados quando PASSOU pelo gate
                          // (recorrente realmente iniciado OU pagamento confirmado)
                          // sao AZUIS, como o usuario pediu (consistente com avatar e
                          // badge Recorrente).
                          if (statusMeta.tone === "success" || statusMeta.tone === "info" || statusMeta.tone === "default") {
                            return (
                              <>
                                <div className="mt-4 rounded-xl border border-[#2563eb]/35 bg-[rgba(37,99,235,0.12)] px-4 py-3">
                                  <div className="font-semibold text-[#1e3a8a]">
                                    {statusMeta.title}
                                  </div>
                                  <div className="mt-0.5 text-[13px] text-[#1d4ed8]/80">
                                    {statusMeta.body}
                                  </div>
                                </div>
                              </>
                            );
                          }
                          // Apenas tone=warning continua em laranja (problemas/rejeicoes).
                          return (
                            <div className="mt-4 rounded-xl border border-[rgba(234,88,12,0.35)] bg-[rgba(234,88,12,0.14)] px-4 py-3">
                              <div className="flex items-start gap-3">
                                <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#ea580c]/20">
                                  <AlertCircle className="h-5 w-5 text-[#9a3412]" />
                                </div>
                                <div className="min-w-0">
                                  <div className="font-semibold !text-[#9a3412]">
                                    {statusMeta.title}
                                  </div>
                                  <div className="mt-0.5 text-[13px] text-[#9a3412]/80">
                                    {statusMeta.body}
                                  </div>
                                </div>
                              </div>
                            </div>
                          );
                        })()}
                      </div>

                      {/* CARD 4: Próxima aula */}
                      <div className={
                        "overflow-hidden rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] p-5 shadow-none transition-opacity " +
                        (bookingLocationOk
                          ? ""
                          : "opacity-50 pointer-events-none select-none cursor-not-allowed")
                      }>
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-center gap-2">
                            <CalendarIcon className="h-5 w-5 text-[var(--app-text-70)]" />
                            <div className="text-[15px] font-bold text-[var(--app-text-85)]">
                              Próxima aula
                            </div>
                          </div>
                          {(() => {
                            const lead = selectedLead as any;
                            const rrcs = String((lead as any)?.recurring_registration_step ?? "").trim();
                            const rrcsNum = rrcs !== "" && !Number.isNaN(Number(rrcs)) ? Number(rrcs) : (((lead as any)?.recurring_registration_step as number) ?? 0);
                            const isRecurringConcluded = isLeadMatriculaConcluida(lead);
                            const hasStep = typeof rrcsNum === "number" && rrcsNum > 0;
                            const hasRecurringPass =
                              typeof (lead as any)?.recurring_registration_password === "string" &&
                              String((lead as any).recurring_registration_password).trim().length >= 4;
                            const hasLegacyTempPass =
                              typeof (lead as any)?.signup_password_raw_temp === "string" &&
                              String((lead as any).signup_password_raw_temp).trim().length >= 4;
                            const cadastroOuConcluido = hasStep || hasRecurringPass || hasLegacyTempPass || isRecurringConcluded;

                            const hasExp = hasActiveExperimentalDisplaySignal(lead);
                            const weekdayRaw = String(lead?.recurring_weekday ?? "").trim();
                            const timeRaw = String(lead?.recurring_start_time ?? "").trim();
                            const freqRaw = String(lead?.recurring_frequency ?? "").trim();
                            const hasRec = Boolean(weekdayRaw || timeRaw || freqRaw);
                            // REGRA DE PRECEDENCIA 100% IGUAL AO AVATAR:
                            // PASSOU DO CADASTRO INICIAL OU JA CONCLUIU -> SEMPLE AZUL "Recorrente" e nunca "Experimental".
                            if (cadastroOuConcluido) {
                              return (
                                <div className="inline-flex h-7 shrink-0 items-center justify-center rounded-full border border-[#2563eb]/30 bg-[rgba(37,99,235,0.12)] px-3 text-[11px] font-bold uppercase tracking-wide text-[#1d4ed8]">
                                  Recorrente
                                </div>
                              );
                            }
                            const isExpFirst = !hasRec && hasExp;
                            const isRecFirst = hasRec && !hasExp;
                            if (isExpFirst) return (
                              <div className="inline-flex h-7 shrink-0 items-center justify-center rounded-full border border-emerald-500/35 bg-emerald-500/10 px-3 text-[11px] font-bold uppercase tracking-wide text-emerald-700">
                                Experimental
                              </div>
                            );
                            if (isRecFirst) return (
                              <div className="inline-flex h-7 shrink-0 items-center justify-center rounded-full border border-[#ea580c]/30 bg-[rgba(234,88,12,0.12)] px-3 text-[11px] font-bold uppercase tracking-wide text-[#9a3412]">
                                Recorrente
                              </div>
                            );
                            if (hasExp && hasRec) return (
                              <div className="inline-flex h-7 shrink-0 items-center justify-center rounded-full border border-emerald-500/35 bg-emerald-500/10 px-3 text-[11px] font-bold uppercase tracking-wide text-emerald-700">
                                Experimental
                              </div>
                            );
                            return null;
                          })()}
                        </div>
                        {(() => {
                          const lead = selectedLead as any;
                          const rrcs = String(lead?.recurring_registration_step ?? "").trim();
                          const rrcsNum = rrcs !== "" && !Number.isNaN(Number(rrcs)) ? Number(rrcs) : (((lead as any)?.recurring_registration_step as number) ?? 0);
                          const isConcluded = isLeadMatriculaConcluida(selectedLead);
                          const hasStep = typeof rrcsNum === "number" && rrcsNum > 0;
                          const hasRecurringPass =
                            typeof (lead as any)?.recurring_registration_password === "string" &&
                            String((lead as any).recurring_registration_password).trim().length >= 4;
                          const hasLegacyTempPass =
                            typeof (lead as any)?.signup_password_raw_temp === "string" &&
                            String((lead as any).signup_password_raw_temp).trim().length >= 4;
                          const cadastroOuConcluido = hasStep || hasRecurringPass || hasLegacyTempPass || isConcluded;
                          const pendingRecurringScheduleMeta = buildRecurringPendingScheduleCardMeta(selectedLead);

                          if (cadastroOuConcluido) {
                            const wd = String(lead?.recurring_class_weekday_label ?? lead?.recurring_class_weekday ?? "").trim();
                            const tm = String(lead?.recurring_class_lead_time ?? lead?.recurring_class_professor_time ?? "").trim();
                            const st = String(lead?.recurring_class_status ?? "").trim();
                            const rcsLabelFn = (raw: string) => {
                              const n = raw.toLowerCase().trim();
                              if (n === "cadastro_plataforma_pendente") return "Cadastro de matrícula incompleto";
                              return raw;
                            };
                            const hasAny = Boolean(wd || tm || st);
                            const nextOcc = (() => {
                              try { return buildRecurringNextOccurrenceNiceLabel(selectedLead); } catch { return null; }
                            })();
                          const recurringInfo = (() => {
                            try { return buildRecurringScheduleDisplayInfo(selectedLead); } catch { return null; }
                          })();
                            if (isConcluded) {
                              return (
                              <>
                                <div className="mt-4 flex items-start gap-3 rounded-xl border border-[#2563eb]/35 bg-[rgba(37,99,235,0.12)] px-4 py-3">
                                  <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#2563eb]/20 text-[#1d4ed8]">
                                    <RefreshCw className="h-5 w-5" />
                                  </div>
                                  <div className="min-w-0">
                                    <div className="font-semibold text-[#1e3a8a] truncate">
                                      {(() => {
                                        const parts: string[] = [];
                                        if (nextOcc?.weekdayWithDate) parts.push(`${nextOcc.weekdayWithDate}`);
                                        else if (wd) parts.push(`${wd}`);
                                        if (nextOcc?.time) parts.push(`às ${nextOcc.time.replace(/h$/i, "")}`);
                                        else if (tm) parts.push(`às ${tm}`);
                                        if (parts.length === 0 && st) parts.push(`${rcsLabelFn(st)}`);
                                        if (parts.length === 0) return "Aulas recorrentes ativas.";
                                        return `${parts.join(" ")}`;
                                      })()}
                                    </div>
                                    <div className="mt-0.5 text-[13px] text-[#1d4ed8]/80">
                                      Aulas recorrentes semanais para este aluno.
                                    </div>
                                  </div>
                                </div>
                                <div className="mt-4 flex justify-end gap-2">
                                  <button
                                    type="button"
                                    onClick={() => handleOpenRecurringInfo(selectedLead)}
                                    className="inline-flex h-10 items-center justify-center gap-2 rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-4 text-[13px] font-semibold text-[var(--app-text-85)] hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-55"
                                    disabled={!recurringInfo}
                                    title={!recurringInfo ? "Dados do horário recorrente indisponíveis." : undefined}
                                  >
                                    <Info className="h-4 w-4" />
                                    Mais informações
                                  </button>
                                </div>
                              </>
                              );
                            }
                            if (hasAny) {
                              if (pendingRecurringScheduleMeta) {
                                return (
                                  <div className="mt-4 flex items-start gap-3 rounded-xl border border-[#2563eb]/35 bg-[rgba(37,99,235,0.12)] px-4 py-3">
                                    <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#2563eb]/20 text-[#1d4ed8]">
                                      <RefreshCw className="h-5 w-5" />
                                    </div>
                                    <div className="min-w-0">
                                      <div className="font-semibold text-[#1e3a8a] truncate">
                                        {pendingRecurringScheduleMeta.title}
                                      </div>
                                      <div className="mt-0.5 text-[13px] text-[#1d4ed8]/80">
                                        {pendingRecurringScheduleMeta.body}
                                      </div>
                                    </div>
                                  </div>
                                );
                              }
                              return (
                                <>
                                  <div className="mt-4 flex items-start gap-3 rounded-xl border border-[#2563eb]/35 bg-[rgba(37,99,235,0.12)] px-4 py-3">
                                    <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#2563eb]/20 text-[#1d4ed8]">
                                      <RefreshCw className="h-5 w-5" />
                                    </div>
                                    <div className="min-w-0">
                                      <div className="font-semibold text-[#1e3a8a] truncate">
                                        {(() => {
                                          const parts: string[] = [];
                                          if (nextOcc?.weekdayWithDate) parts.push(`${nextOcc.weekdayWithDate}`);
                                          else if (wd) parts.push(`${wd}`);
                                          if (nextOcc?.time) parts.push(`às ${nextOcc.time.replace(/h$/i, "")}`);
                                          else if (tm) parts.push(`às ${tm}`);
                                          if (parts.length === 0 && st) parts.push(`${rcsLabelFn(st)}`);
                                          if (parts.length === 0) return "Aula recorrente cadastrada.";
                                          return parts.join(" ");
                                        })()}
                                      </div>
                                      <div className="mt-0.5 text-[13px] text-[#1d4ed8]/80">
                                        Dia e horário escolhidos no link de matrícula.
                                      </div>
                                    </div>
                                  </div>
                                  <div className="mt-4 flex justify-end gap-2">
                                    <button
                                      type="button"
                                      onClick={() => handleOpenRecurringInfo(selectedLead)}
                                      className="inline-flex h-10 items-center justify-center gap-2 rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-4 text-[13px] font-semibold text-[var(--app-text-85)] hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-55"
                                      disabled={!recurringInfo}
                                      title={!recurringInfo ? "Dados do horário recorrente indisponíveis." : undefined}
                                    >
                                      <Info className="h-4 w-4" />
                                      Mais informações
                                    </button>
                                  </div>
                                </>
                              );
                            }
                            return (
                              <div className="mt-4 flex items-start gap-3 rounded-xl border border-[#2563eb]/35 bg-[rgba(37,99,235,0.1)] px-4 py-3">
                                <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#2563eb]/20 text-[#1d4ed8]">
                                  <CalendarIcon className="h-5 w-5" />
                                </div>
                                <div className="min-w-0">
                                  <div className="font-semibold text-[#1e3a8a] truncate">
                                    Aguardando agendamento recorrente
                                  </div>
                                  <div className="mt-0.5 text-[13px] text-[#1d4ed8]/80">
                                    O aluno iniciou o cadastro no link de matrícula. Quando ele concluir as etapas de dia/horário no link, os dados das aulas recorrentes aparecerão aqui automaticamente.
                                  </div>
                                </div>
                              </div>
                            );
                          }

                          // ================== FLUXO EXPERIMENTAL (sem cadastro recorrente iniciado) ==================
                          const expBestBooking =
                            (selectedLead as any)?.latest_experimental_class_booking ??
                            (selectedLead as any)?.experimental_class_booking ??
                            (selectedLead as any)?.future_experimental_class_booking;
                          const expBk = expBestBooking as any;
                          const expSelectedLeadIsGroupAssigned =
                            isLeadAssignedToExperimentalGroup(selectedLead);
                          const expEffectiveStatus =
                            String(
                              expBk?.status ??
                                (selectedLead as any)?.experimental_class_booking_status ??
                                (selectedLead as any)?.experimental_class_status ??
                                "",
                            )
                              .trim()
                              .toLowerCase();
                          const cancelled = expEffectiveStatus === "cancelled";
                          if (cancelled) {
                            return (
                              <>
                                <div className="mt-4 flex items-start gap-3 rounded-xl border border-red-500/35 bg-red-500/10 px-4 py-3">
                                  <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-red-500/20 text-red-700">
                                    <CalendarIcon className="h-5 w-5" />
                                  </div>
                                  <div className="min-w-0">
                                    <div className="font-semibold text-red-800 truncate">
                                      {(() => {
                                        const label = String(expMeta.label ?? "").trim();
                                        if (!label) return "Aula cancelada";
                                        if (label.toLowerCase().startsWith("aula em:")) {
                                          return "Aula cancelada em:" + label.slice("aula em:".length);
                                        }
                                        return label.replace(/^Aula em:\s*/i, "Aula cancelada em: ");
                                      })()}
                                    </div>
                                    <div className="mt-0.5 text-[13px] text-red-700/80">
                                      Horário cancelado.
                                    </div>
                                  </div>
                                </div>
                                {!expSelectedLeadIsGroupAssigned ? (
                                  <div className="mt-4 flex justify-end">
                                    <button
                                      type="button"
                                      onClick={() => handleOpenExperimentalBooking(selectedLead)}
                                      className="inline-flex h-10 items-center justify-center gap-2 rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-4 text-[13px] font-semibold text-[var(--app-text-85)] hover:bg-[var(--app-hover)]"
                                      title="Reagendar esta aula experimental."
                                    >
                                      <Plus className="h-4 w-4" />
                                      Reagendar
                                    </button>
                                  </div>
                                ) : null}
                              </>
                            );
                          }

                          if (expMeta.tone === "success") {
                            const sl = selectedLead;
                            const bk2 = expBestBooking as any;
                            const expEffectiveStatus =
                              String(
                                bk2?.status ??
                                  (sl as any).experimental_class_booking_status ??
                                  (sl as any).experimental_class_status ??
                                  "",
                              )
                                .trim()
                                .toLowerCase();
                            const cancelled2 = expEffectiveStatus === "cancelled";
                            return (
                              <>
                                {cancelled2 ? (
                                  <div className="mt-4 flex items-start gap-3 rounded-xl border border-red-500/35 bg-red-500/10 px-4 py-3">
                                    <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-red-500/20 text-red-700">
                                      <CalendarIcon className="h-5 w-5" />
                                    </div>
                                    <div className="min-w-0">
                                      <div className="font-semibold text-red-800 truncate">
                                        {(() => {
                                          const label = String(expMeta.label ?? "").trim();
                                          if (!label) return "Aula cancelada";
                                          if (label.toLowerCase().startsWith("aula em:")) {
                                            return "Aula cancelada em:" + label.slice("aula em:".length);
                                          }
                                          return label.replace(/^Aula em:\s*/i, "Aula cancelada em: ");
                                        })()}
                                      </div>
                                      <div className="mt-0.5 text-[13px] text-red-700/80">
                                        Horário cancelado.
                                      </div>
                                    </div>
                                  </div>
                                ) : (
                                  <div className="mt-4 flex items-start gap-3 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-3">
                                    <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/20 text-emerald-700">
                                      <CalendarIcon className="h-5 w-5" />
                                    </div>
                                    <div className="min-w-0">
                                      <div className="font-semibold text-emerald-800 truncate">
                                        {expMeta.label}
                                      </div>
                                      <div className="mt-0.5 text-[13px] text-emerald-700/80">
                                        Horário confirmado para o registro.
                                      </div>
                                    </div>
                                  </div>
                                )}
                                <div className="mt-4 flex justify-end gap-2">
                                  {!cancelled2 ? (
                                    <button
                                      type="button"
                                      onClick={() => handleOpenExpInfo(selectedLead)}
                                      className="inline-flex h-10 items-center justify-center gap-2 rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-4 text-[13px] font-semibold text-[var(--app-text-85)] hover:bg-[var(--app-hover)]"
                                    >
                                      <Info className="h-4 w-4" />
                                      Mais informações
                                    </button>
                                  ) : null}
                                  {!expSelectedLeadIsGroupAssigned ? (
                                    <button
                                      type="button"
                                      onClick={() => handleOpenExperimentalBooking(selectedLead)}
                                      className="inline-flex h-10 items-center justify-center gap-2 rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-4 text-[13px] font-semibold text-[var(--app-text-85)] hover:bg-[var(--app-hover)]"
                                      title="Reagendar esta aula experimental."
                                    >
                                      <Plus className="h-4 w-4" />
                                      Reagendar
                                    </button>
                                  ) : null}
                                </div>
                              </>
                            );
                          }

                          return (
                            <>
                              <div className="mt-4 flex items-start gap-3 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 py-3">
                                <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--app-solid-surface)] border border-[var(--app-border)] text-[var(--app-text-70)]">
                                  <CalendarIcon className="h-5 w-5" />
                                </div>
                                <div className="min-w-0">
                                  <div className="font-semibold text-[var(--app-text-85)]">
                                    Nenhuma aula agendada
                                  </div>
                                  <div className="mt-0.5 text-[13px] text-[var(--app-text-60)]">
                                    Este registro ainda não possui aulas agendadas.
                                  </div>
                                </div>
                              </div>
                              <div className="mt-4 flex justify-end">
                                <button
                                  type="button"
                                  onClick={() => handleOpenExperimentalBooking(selectedLead)}
                                  className="inline-flex h-10 items-center justify-center gap-2 rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-4 text-[13px] font-semibold text-[var(--app-text-85)] hover:bg-[var(--app-hover)]"
                                >
                                  <Plus className="h-4 w-4" />
                                  Agendar
                                </button>
                              </div>
                            </>
                          );
                        })()}
                      </div>
                    </div>
                  ) : null}

                  {/* ============== AGENDAMENTOS ============== */}
                  {activeTab === "agendamentos" ? (
                    <div className="grid w-full grid-cols-1 gap-4 xl:grid-cols-1">
                      {(() => {
                        if (showRecurringCard) {
                          const recAssigned = recurringAssignedProfessorForLead(sl);
                          const recIsGroupAssigned = isLeadAssignedToRecurringGroup(sl);
                          const recHasPhone = Boolean(String(sl?.phone ?? "").trim());
                          const recWdRaw = String((sl as any).recurring_class_weekday ?? (sl as any).recurring_class_weekday_label ?? "").trim().toLowerCase();
                          const recWdOk = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"].includes(
                            recWdRaw === "segunda" || recWdRaw === "seg" ? "mon"
                              : recWdRaw === "terça" || recWdRaw === "terca" || recWdRaw === "ter" ? "tue"
                              : recWdRaw === "quarta" || recWdRaw === "qua" ? "wed"
                              : recWdRaw === "quinta" || recWdRaw === "qui" ? "thu"
                              : recWdRaw === "sexta" || recWdRaw === "sex" ? "fri"
                              : recWdRaw === "sábado" || recWdRaw === "sabado" || recWdRaw === "sab" ? "sat"
                              : recWdRaw === "domingo" || recWdRaw === "dom" ? "sun"
                              : recWdRaw
                          );
                          const recProfTimeRaw = String((sl as any).recurring_class_professor_time ?? "").trim();
                          const recLeadTimeRaw = String((sl as any).recurring_class_lead_time ?? "").trim();
                          const recTimeOk = Boolean(recProfTimeRaw) || Boolean(recLeadTimeRaw);
                          const recSchedOk = recWdOk && recTimeOk;
                          const recPaymentConfirmed = hasLeadConfirmedPaymentForRecurringNotificationsClient(sl);
                          const recCanSendDisparo = Boolean(recPaymentConfirmed && recAssigned && recHasPhone && !recSendingNotification);
                          const recHorarioLabel = buildRecurringScheduleCardLabel(sl);
                          return (
                            <div className="relative overflow-hidden rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] p-5 shadow-none">
                              <div className="flex flex-wrap items-start justify-between gap-3">
                                <div className="flex items-center gap-2 shrink-0 min-w-[190px] max-w-full min-[1201px]:self-center">
                                  <RefreshCw className="h-5 w-5 shrink-0 text-[var(--app-text-70)]" />
                                  <div className="text-[15px] font-bold text-[var(--app-text-85)] truncate">
                                    {recIsGroupAssigned ? "Aula recorrente em grupo" : "Aulas recorrentes"}
                                  </div>
                                </div>
                                <div className="flex flex-wrap items-stretch justify-start sm:justify-end gap-2 sm:gap-3 w-full sm:w-auto min-w-0 sm:mt-0 mt-6">
                                  {!recIsGroupAssigned ? (
                                    <div className="flex w-full sm:w-auto shrink-0">
                                      <button
                                        type="button"
                                        onClick={() => void handleSendRecurringDisparo(sl)}
                                        disabled={!recCanSendDisparo}
                                        title={(() => {
                                          if (!recPaymentConfirmed) return "Confirme o pagamento pelo painel antes de disparar.";
                                          if (!recAssigned) return "Selecione o professor das aulas recorrentes antes de disparar.";
                                          if (!recHasPhone) return "Registro não possui telefone cadastrado para receber a notificação.";
                                          return "Disparar lembretes recorrentes agora.";
                                        })()}
                                        className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl transition-all bg-[#2563eb] px-5 text-[13px] font-semibold !text-white shadow-none disabled:cursor-not-allowed disabled:opacity-55 sm:w-auto"
                                      >
                                        <Zap className="h-4 w-4 shrink-0" />
                                        {recSendingNotification ? "Disparando..." : "Disparar"}
                                      </button>
                                    </div>
                                  ) : null}
                                  <div className="relative w-full sm:w-auto shrink-0 min-w-0 sm:max-w-[320px]">
                                    <button
                                      type="button"
                                      onClick={() => void handleOpenExperimentalGroupModal(sl)}
                                      className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 text-[13px] font-semibold text-[var(--app-text-85)] transition hover:bg-[var(--app-hover)] sm:w-auto"
                                      title="Gerenciar turma deste registro."
                                    >
                                      <Users className="h-4 w-4 shrink-0 text-[var(--app-text-65)]" />
                                      <span className="truncate">Gerenciar turma</span>
                                    </button>
                                  </div>
                                </div>
                              </div>
                              {!recSchedOk ? (
                                <div className="mt-4 flex items-start gap-3 rounded-xl border border-[#2563eb]/35 bg-[rgba(37,99,235,0.10)] px-4 py-3">
                                  <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#2563eb]/20 text-[#1e40af]">
                                    <RefreshCw className="h-5 w-5" />
                                  </div>
                                  <div className="min-w-0">
                                    <div className="font-semibold text-[#1e3a8a] truncate">
                                      {recWdOk && !recTimeOk
                                        ? "Aguardando horário recorrente"
                                        : !recWdOk && recTimeOk
                                          ? "Aguardando dia recorrente"
                                          : "Aguardando dia e horário recorrente"}
                                    </div>
                                    <div className="mt-0.5 text-[13px] text-[#1d4ed8]/80">
                                      {recWdOk && !recTimeOk
                                        ? "Após o aluno definir o horário, os dados aparecerão aqui."
                                        : !recWdOk && recTimeOk
                                          ? "Após o aluno definir o dia da semana, os dados aparecerão aqui."
                                          : "Após o aluno definir o dia e o horário, os dados aparecerão aqui."}
                                    </div>
                                  </div>
                                </div>
                              ) : (
                                <div className="mt-4 flex items-start gap-3 rounded-xl border border-[#2563eb]/35 bg-[rgba(37,99,235,0.10)] px-4 py-3">
                                  <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#2563eb]/20 text-[#1e40af]">
                                    <CalendarIcon className="h-5 w-5" />
                                  </div>
                                  <div className="min-w-0">
                                    <div className="font-semibold text-[#1e3a8a] truncate">
                                      {recHorarioLabel}
                                    </div>
                                    <div className="mt-0.5 text-[13px] text-[#1d4ed8]/80">
                                      Horário semanal recorrente salvo para o registro.
                                    </div>
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        }
                        const expTone = buildExperimentalMetaForList(sl).tone;
                        if (expTone === "success") {
                          const expAssigned = experimentalAssignedProfessorForLead(sl);
                          const expIsGroupAssigned = isLeadAssignedToExperimentalGroup(sl);
                          const expUsesGroupFlow = isLeadMarkedForExperimentalGroup(sl);
                          const expSavedLink = experimentalLessonLinkForLead(sl);
                          const expHasPhone = Boolean(String(sl?.phone ?? "").trim());
                          const expBestBooking =
                            (sl as any).latest_experimental_class_booking ??
                            (sl as any).experimental_class_booking ??
                            (sl as any).future_experimental_class_booking;
                          const bk = expBestBooking as any;
                          const expEffectiveAttendance =
                            String(bk?.attendance_status ?? (sl as any).experimental_class_attendance_status ?? "").trim();
                          const expEffectiveStatus =
                            String(bk?.status ?? (sl as any).experimental_class_booking_status ?? (sl as any).experimental_class_status ?? "").trim().toLowerCase();
                          const expClassJaPassou = isExperimentalClassPast(sl);
                          const expDisparoJaFoiFeito = experimentalHasAnyDisparoConcluido(sl);
                          const expHasAttendanceStatus = Boolean(expEffectiveAttendance) || expDisparoJaFoiFeito || (expClassJaPassou && experimentalLockedProf);
                          // ============================================================
                          // REGRA ALTERADA (user: 'podera sim!' 2026-09-29):
                          //   Aula cancelada agora PODE ser editada/reagendada/professor
                          //   alterado/link salvo/disparada.
                          //   BLOQUEIOS PERMANECEM: hasAttendance (attendance/disparo feito)
                          // ============================================================
                          const expBookingIsCancelled = expEffectiveStatus === "cancelled";
                          const expCanShowDisparar = !experimentalHasAnyDisparoConcluido(sl);
                          const expCanSendDisparo = Boolean(expAssigned && expSavedLink && expHasPhone && !expSendingNotification && !experimentalLockedProf);
                          const expLessonLinkSaveDisabled = (() => {
                            const d = experimentalLessonLinkDraft.trim();
                            if (!d && !expSavedLink) return true;
                            if (d === expSavedLink) return true;
                            if (expSavingLessonLink || experimentalLockedProf) return true;
                            return false;
                          })();
                          return (
                            <div className="relative overflow-hidden rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] p-5 shadow-none">
                              <div className="flex flex-wrap items-start justify-between gap-3">
                                <div className="flex items-center gap-2 shrink-0 min-w-[190px] max-w-full min-[1201px]:self-center">
                                  <CalendarIcon className="h-5 w-5 shrink-0 text-[var(--app-text-70)]" />
                                  <div className="text-[15px] font-bold text-[var(--app-text-85)] truncate">
                                    {expIsGroupAssigned ? "Aula experimental em grupo" : "Aula experimental"}
                                  </div>
                                </div>
                                <div className="flex flex-wrap items-stretch justify-start sm:justify-end gap-2 sm:gap-3 w-full sm:w-auto min-w-0 sm:mt-0 mt-6">
                                  {!expIsGroupAssigned && expCanShowDisparar ? (
                                    <div className="flex w-full sm:w-auto shrink-0">
                                      <button
                                        type="button"
                                        onClick={() => void handleSendStudentNotificationExperimental(sl)}
                                        disabled={!expCanSendDisparo}
                                        title={(() => {
                                          if (!expSavedLink && !expAssigned) {
                                            return "Adicione o link da aula e selecione o professor antes de disparar.";
                                          }
                                          if (!expSavedLink) {
                                            return "Adicione o link da aula experimental antes de disparar a notificação.";
                                          }
                                          if (!expAssigned) {
                                            return "Selecione o professor responsável antes de disparar.";
                                          }
                                          if (!expHasPhone) {
                                            return "Registro não possui telefone cadastrado para receber a notificação.";
                                          }
                                          return "Disparar notificações agora.";
                                        })()}
                                        className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl transition-all bg-[var(--app-btn-primary-bg)] px-5 text-[13px] font-semibold !text-[var(--app-btn-primary-fg)] shadow-none disabled:cursor-not-allowed disabled:opacity-55 sm:w-auto"
                                      >
                                        <Zap className="h-4 w-4 shrink-0" />
                                        {expSendingNotification ? "Disparando..." : "Disparar"}
                                      </button>
                                    </div>
                                  ) : null}
                                  {expHasAttendanceStatus ? (
                                    <div className="hidden sm:flex shrink-0">
                                      <button
                                        type="button"
                                        onClick={() => void handleSendExperimentalPostAttendanceMessage(sl)}
                                        disabled={Boolean(expSendingPostAttendanceId) || Boolean((sl as any)?.experimental_class_post_attendance_message_sent_at || (sl as any)?.experimental_class_booking?.post_attendance_message_sent_at) || !expHasPhone}
                                        title={(() => {
                                          const alreadySent = Boolean(
                                            (sl as any)?.experimental_class_post_attendance_message_sent_at ||
                                              (sl as any)?.experimental_class_booking?.post_attendance_message_sent_at,
                                          );
                                          if (expSendingPostAttendanceId) {
                                            return "Enviando a mensagem de matrícula para este registro.";
                                          }
                                          if (alreadySent) {
                                            return "A mensagem de matrícula já foi enviada para este registro.";
                                          }
                                          if (!expHasPhone) {
                                            return "Registro não possui telefone cadastrado para receber a mensagem de matrícula.";
                                          }
                                          return "Enviar a mensagem de matrícula para o aluno após a aula experimental.";
                                        })()}
                                        className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-emerald-500/30 bg-emerald-500/10 text-emerald-800 hover:bg-emerald-500/15 disabled:cursor-not-allowed disabled:opacity-55"
                                      >
                                        {expSendingPostAttendanceId ? (
                                          <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                                        ) : (
                                          <Check className="h-4 w-4 shrink-0 text-emerald-700" />
                                        )}
                                      </button>
                                    </div>
                                  ) : null}
                                  <div className="flex w-full sm:w-auto shrink-0">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        if (expIsGroupAssigned) {
                                          void handleOpenExperimentalGroupModal(sl);
                                          return;
                                        }
                                        handleOpenExperimentalBooking(sl);
                                      }}
                                      disabled={false}
                                      title={expIsGroupAssigned ? "Gerenciar turma desta aula experimental em grupo." : "Reagendar esta aula experimental."}
                                      className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-4 text-[13px] font-semibold text-[var(--app-text-85)] hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-55 sm:w-auto"
                                    >
                                      <Plus className="h-4 w-4" />
                                      {expIsGroupAssigned ? "Gerenciar turma" : "Reagendar"}
                                    </button>
                                  </div>
                                  {!expIsGroupAssigned ? (
                                  <div className="relative w-full sm:w-auto shrink-0 min-w-0 sm:max-w-[320px]">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (experimentalLockedProf) {
                                        if (expHasAttendanceStatus) {
                                          modalToast.warning("Professor não pode ser alterado após comparecimento marcado.");
                                        } else {
                                          modalToast.warning("Professor não pode ser alterado após o disparo ser realizado.");
                                        }
                                        return;
                                      }
                                      setExpAssignProfDropdownOpen((v) => !v);
                                    }}
                                    onBlur={() => {
                                      setTimeout(() => setExpAssignProfDropdownOpen(false), 180);
                                    }}
                                    disabled={expAssigningProfessor || experimentalLockedProf}
                                    className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 text-[13px] font-semibold text-[var(--app-text-85)] transition hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-55 sm:w-auto"
                                    title={(() => {
                                      if (experimentalLockedProf) {
                                        if (expHasAttendanceStatus) {
                                          return "Professor não pode ser alterado após comparecimento marcado.";
                                        }
                                        return "Professor não pode ser alterado após o disparo ser realizado.";
                                      }
                                      return expAssigned
                                        ? `Professor vinculado: ${expAssigned.name}`
                                        : "Selecionar professor responsável pela aula experimental";
                                    })()}
                                  >
                                    {expAssigningProfessor ? (
                                      <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                                    ) : (
                                      <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--app-text-65)]" />
                                    )}
                                    <span className="truncate">
                                      {expAssigned
                                        ? `${expAssigned.name}`
                                        : "Selecionar professor"}
                                    </span>
                                    <ChevronDown className="h-4 w-4 shrink-0 text-[var(--app-text-65)]" />
                                  </button>
                                  {expAssignProfDropdownOpen ? (
                                    <div className="absolute right-0 top-full z-[380] mt-2 flex w-[300px] flex-col gap-1 overflow-hidden rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] p-1.5 shadow-lg">
                                      {EXPERIMENTAL_PROFESSOR_OPTIONS_CLIENT.map((opt) => {
                                        const isActive = expAssigned?.phone === opt.phone && expAssigned?.name === opt.name;
                                        const optionDisabled = expAssigningProfessor || experimentalLockedProf;
                                        return (
                                          <button
                                            key={opt.phone}
                                            type="button"
                                            disabled={optionDisabled}
                                            onClick={() => {
                                              if (experimentalLockedProf) {
                                                if (expHasAttendanceStatus) {
                                                  modalToast.warning("Professor não pode ser alterado após comparecimento marcado.");
                                                } else {
                                                  modalToast.warning("Professor não pode ser alterado após o disparo ser realizado.");
                                                }
                                                setExpAssignProfDropdownOpen(false);
                                                return;
                                              }
                                              setExpAssignProfDropdownOpen(false);
                                              void handleAssignProfessorExperimental(sl, { name: opt.name, phone: opt.phone });
                                            }}
                                            className={[
                                              "flex w-full items-center justify-between gap-3 rounded-xl px-3.5 py-3 text-left transition",
                                              isActive
                                                ? "border border-emerald-500/30 bg-emerald-500/10"
                                                : "border border-transparent hover:bg-[var(--app-hover)]",
                                              "disabled:cursor-not-allowed disabled:opacity-55",
                                            ].join(" ")}
                                            title={
                                              experimentalLockedProf
                                                ? expHasAttendanceStatus
                                                  ? "Professor não pode ser alterado após comparecimento marcado."
                                                  : "Professor não pode ser alterado após o disparo ser realizado."
                                                : ""
                                            }
                                          >
                                            <div className="min-w-0 flex-1">
                                              <div className="truncate text-[13px] font-semibold text-[var(--app-text-85)]">
                                                {opt.name}
                                              </div>
                                            </div>
                                            {isActive ? (
                                              <div className="inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.12em] text-emerald-700">
                                                <Check className="h-3 w-3 shrink-0" />
                                                Atual
                                              </div>
                                            ) : null}
                                          </button>
                                        );
                                      })}
                                    </div>
                                  ) : null}
                                </div>
                                  ) : null}
                                  {!expIsGroupAssigned ? (
                                  <button
                                    type="button"
                                    onClick={() => void handleCancelExperimentalBooking(sl)}
                                    disabled={(() => {
                                      if (expCancellingBookingId === String(bk?.id ?? "").trim()) return true;
                                      if (expBookingIsCancelled) return true;
                                      if (expHasAttendanceStatus) return true;
                                      if (experimentalLockedProf) return true;
                                      if (!expAssigned) return true;
                                      return false;
                                    })()}
                                    title={(() => {
                                      if (expBookingIsCancelled) {
                                        return "Agendamento já foi cancelado.";
                                      }
                                      if (expHasAttendanceStatus) {
                                        return "Agendamento não pode ser cancelado após comparecimento marcado.";
                                      }
                                      if (experimentalLockedProf) {
                                        return "Agendamento não pode ser cancelado após o disparo ser realizado.";
                                      }
                                      if (!expAssigned) {
                                        return "Selecione o professor responsável antes de cancelar o agendamento.";
                                      }
                                      if (expCancellingBookingId === String(bk?.id ?? "").trim()) {
                                        return "Cancelando agendamento...";
                                      }
                                      return "Cancelar este agendamento de aula experimental.";
                                    })()}
                                    className="hidden sm:inline-flex h-10 w-10 shrink-0 items-center justify-center gap-2 rounded-xl border border-red-500/30 bg-red-500/10 text-red-700 transition hover:bg-red-500/15 disabled:cursor-not-allowed disabled:opacity-55"
                                  >
                                    {expCancellingBookingId === String(bk?.id ?? "").trim() ? (
                                      <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                                    ) : (
                                      <X className="h-4 w-4 shrink-0" />
                                    )}
                                  </button>
                                  ) : null}
                                </div>
                                <div className="flex sm:hidden absolute top-5 right-5 z-10 items-center gap-2">
                                  {expHasAttendanceStatus ? (
                                    <button
                                      type="button"
                                      onClick={() => void handleSendExperimentalPostAttendanceMessage(sl)}
                                      disabled={Boolean(expSendingPostAttendanceId) || Boolean((sl as any)?.experimental_class_post_attendance_message_sent_at || (sl as any)?.experimental_class_booking?.post_attendance_message_sent_at) || !expHasPhone}
                                      title={(() => {
                                        const alreadySent = Boolean(
                                          (sl as any)?.experimental_class_post_attendance_message_sent_at ||
                                            (sl as any)?.experimental_class_booking?.post_attendance_message_sent_at,
                                        );
                                        if (expSendingPostAttendanceId) {
                                          return "Enviando a mensagem de matrícula para este registro.";
                                        }
                                        if (alreadySent) {
                                          return "A mensagem de matrícula já foi enviada para este registro.";
                                        }
                                        if (!expHasPhone) {
                                          return "Registro não possui telefone cadastrado para receber a mensagem de matrícula.";
                                        }
                                        return "Enviar a mensagem de matrícula para o aluno após a aula experimental.";
                                      })()}
                                      className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-emerald-500/30 bg-emerald-500/10 text-emerald-800 hover:bg-emerald-500/15 disabled:cursor-not-allowed disabled:opacity-55"
                                    >
                                      {expSendingPostAttendanceId ? (
                                        <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                                      ) : (
                                        <Check className="h-4 w-4 shrink-0 text-emerald-700" />
                                      )}
                                    </button>
                                  ) : null}
                                  {!expIsGroupAssigned ? (
                                  <button
                                    type="button"
                                    onClick={() => void handleCancelExperimentalBooking(sl)}
                                    disabled={(() => {
                                      if (expCancellingBookingId === String(bk?.id ?? "").trim()) return true;
                                      if (expBookingIsCancelled) return true;
                                      if (expHasAttendanceStatus) return true;
                                      if (experimentalLockedProf) return true;
                                      if (!expAssigned) return true;
                                      return false;
                                    })()}
                                    title={(() => {
                                      if (expBookingIsCancelled) {
                                        return "Agendamento já foi cancelado.";
                                      }
                                      if (expHasAttendanceStatus) {
                                        return "Agendamento não pode ser cancelado após comparecimento marcado.";
                                      }
                                      if (experimentalLockedProf) {
                                        return "Agendamento não pode ser cancelado após o disparo ser realizado.";
                                      }
                                      if (!expAssigned) {
                                        return "Selecione o professor responsável antes de cancelar o agendamento.";
                                      }
                                      if (expCancellingBookingId === String(bk?.id ?? "").trim()) {
                                        return "Cancelando agendamento...";
                                      }
                                      return "Cancelar este agendamento de aula experimental.";
                                    })()}
                                    className="inline-flex h-10 w-10 shrink-0 items-center justify-center gap-2 rounded-xl border border-red-500/30 bg-red-500/10 text-red-700 transition hover:bg-red-500/15 disabled:cursor-not-allowed disabled:opacity-55"
                                  >
                                    {expCancellingBookingId === String(bk?.id ?? "").trim() ? (
                                      <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                                    ) : (
                                      <X className="h-4 w-4 shrink-0" />
                                    )}
                                  </button>
                                  ) : null}
                                </div>
                              </div>
                              {!expIsGroupAssigned && !expAssigned ? (
                                <div className="mt-3 flex sm:hidden min-w-0 items-center gap-2">
                                  <div className="inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.12em] text-amber-700">
                                    <AlertTriangle className="h-3 w-3 shrink-0" />
                                    Escolha o professor
                                  </div>
                                </div>
                              ) : null}
                              {expBookingIsCancelled ? (
                                <div className="mt-4 rounded-xl border border-red-500/35 bg-red-500/10 px-4 py-3">
                                  <div className="text-[13px] font-semibold text-red-800">
                                    {(() => {
                                      const label = String(buildExperimentalMetaForList(sl).label ?? "").trim();
                                      if (!label) return "Aula cancelada";
                                      if (label.toLowerCase().startsWith("aula em:")) {
                                        return "Aula cancelada em:" + label.slice("aula em:".length);
                                      }
                                      return label.replace(/^Aula em:\s*/i, "Aula cancelada em: ");
                                    })()}
                                  </div>
                                  <div className="mt-1 text-[12px] text-red-700/80">
                                    Horário cancelado.
                                  </div>
                                </div>
                              ) : (
                                <div className="mt-4 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 py-3">
                                  <div className="text-[13px] font-semibold text-[var(--app-text-85)]">
                                    {buildExperimentalMetaForList(sl).label}
                                  </div>
                                  <div className="mt-1 text-[12px] text-[var(--app-text-60)]">
                                    Horário definido para esse registro.
                                  </div>
                                </div>
                              )}

                              {!expUsesGroupFlow ? (
                              <div className="mt-5">
                                <div className="flex flex-col items-stretch gap-3 min-[600px]:flex-row min-[600px]:items-end">
                                  <div className="min-w-0 flex-1">
                                    <label className="mb-1.5 block text-[12px] font-semibold text-[var(--app-text-70)]">
                                      Link da aula
                                    </label>
                                    <input
                                      type="url"
                                      inputMode="url"
                                      placeholder="https://meet.google.com/..."
                                      value={experimentalLessonLinkDraft}
                                      onChange={(e) =>
                                        setExpLessonLinkDraftByLeadId((prev) => ({
                                          ...prev,
                                          [sl.id]: e.target.value,
                                        }))
                                      }
                                      className="w-full min-w-0 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 py-3 text-[13px] font-semibold text-[var(--app-text-85)] placeholder:text-[var(--app-text-45)] transition focus:border-[var(--app-border-strong)] focus:outline-none disabled:cursor-not-allowed disabled:opacity-55"
                                      disabled={expSavingLessonLink || experimentalLockedProf}
                                    />
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => void handleSaveLessonLinkExperimental(sl)}
                                    disabled={expLessonLinkSaveDisabled}
                                    className="inline-flex h-[46px] w-full items-center justify-center gap-2 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 text-[13px] font-semibold text-[var(--app-text-85)] transition hover:bg-[var(--app-hover)] min-[600px]:w-auto disabled:cursor-not-allowed disabled:opacity-55"
                                  >
                                    {expSavingLessonLink ? (
                                      <>
                                        <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                                        Salvando...
                                      </>
                                    ) : (
                                      <>
                                        <Save className="h-4 w-4 shrink-0" />
                                        {expSavedLink ? "Atualizar" : "Salvar"}
                                      </>
                                    )}
                                  </button>
                                </div>
                              </div>
                              ) : null}
                            </div>
                          );
                        }
                        return (() => {
                          const groupCardState = deriveExperimentalGroupCardState({
                            lead: sl,
                            settingsEnabled: Boolean(experimentalGroupSettings?.enabled),
                          });
                          return (
                          <div className="overflow-hidden rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] p-5 shadow-none">
                            <div className="flex items-center gap-2">
                              <CalendarIcon className="h-5 w-5 text-[var(--app-text-70)]" />
                              <div className="text-[15px] font-bold text-[var(--app-text-85)]">
                                {isLeadAssignedToExperimentalGroup(sl) ? "Aula experimental em grupo" : "Aula experimental"}
                              </div>
                            </div>
                            <div className="mt-4 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 py-3 text-center">
                              <div className="text-[13px] font-semibold text-[var(--app-text-60)]">
                                Esse registro não possuí agendamentos em aberto.
                              </div>
                            </div>
                            <div className="mt-4 flex justify-end">
                              <button
                                type="button"
                                onClick={() => void handleOpenExperimentalGroupModal(sl)}
                                disabled={groupCardState.disabled}
                                title={groupCardState.disabled ? groupCardState.reasons[0] ?? "Turma em grupo indisponível." : "Gerenciar turma em grupo deste registro."}
                                className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 text-[13px] font-semibold text-[var(--app-text-85)] transition hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-55"
                              >
                                <Users className="h-4 w-4" />
                                Gerenciar turma em grupo
                              </button>
                            </div>
                          </div>
                          );
                        })();
                      })()}
                    </div>
                  ) : null}

                  {/* ============== HISTÓRICO (Contrato) ============== */}
                  {activeTab === "historico" ? (
                    <div className="w-full rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] p-5 shadow-none">
                      {(() => {
                        const csRaw = String((sl as any)?.contract_status ?? "").trim().toLowerCase();
                        const signedAtRaw = String((sl as any)?.contract_signed_at ?? "").trim();
                        const pdfUrlRaw = String((sl as any)?.contract_pdf_url ?? "").trim();
                        const hasContract =
                          Boolean(csRaw) || Boolean(signedAtRaw) || Boolean(pdfUrlRaw);
                        let statusBadge: {
                          label: string;
                          tone: "ok" | "warn" | "muted" | "info";
                        } | null = null;
                        if (csRaw === "assinado" || signedAtRaw || pdfUrlRaw) {
                          statusBadge = { label: "Assinado", tone: "ok" };
                        } else if (csRaw === "aguardando_aceite") {
                          statusBadge = { label: "Aguardando aceite", tone: "warn" };
                        } else if (csRaw === "coletando_dados") {
                          statusBadge = { label: "Preenchendo dados", tone: "info" };
                        } else if (hasContract) {
                          statusBadge = { label: "Em andamento", tone: "info" };
                        }
                        const signedAtNice = (() => {
                          if (!signedAtRaw) return "";
                          try {
                            const d = new Date(signedAtRaw);
                            if (!Number.isFinite(d.getTime())) return signedAtRaw;
                            return d.toLocaleString("pt-BR", {
                              day: "2-digit",
                              month: "2-digit",
                              year: "numeric",
                              hour: "2-digit",
                              minute: "2-digit",
                            });
                          } catch {
                            return signedAtRaw;
                          }
                        })();
                        const wrapperCls = (tone: NonNullable<typeof statusBadge>["tone"]) => {
                          switch (tone) {
                            case "ok":
                              return "border-emerald-500/30 bg-emerald-500/10 text-emerald-800";
                            case "warn":
                              return "border-amber-500/30 bg-amber-500/10 text-amber-800";
                            case "info":
                              return "border-[#2563eb]/35 bg-[rgba(37,99,235,0.10)] text-[#1e3a8a]";
                            default:
                              return "border-[var(--app-border)] bg-[var(--app-solid-surface-2)] text-[var(--app-text-70)]";
                          }
                        };
                        const hasRealContractContent =
                          signedAtRaw || pdfUrlRaw || csRaw === "assinado";
                        if (!hasRealContractContent) {
                          return (
                            <div className="w-full">
                              <div className="flex items-center gap-2">
                                <FileText className="h-5 w-5 text-[var(--app-text-70)]" strokeWidth={2.25} />
                                <div className="text-[15px] font-bold text-[var(--app-text-85)]">
                                  Contrato de matrícula
                                </div>
                              </div>
                              <div className="mt-4 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 py-3 text-center">
                                <div className="text-[13px] font-semibold text-[var(--app-text-60)]">
                                  O contrato ainda não está disponível para esse registro.
                                </div>
                              </div>
                            </div>
                          );
                        }
                        return (
                          <div className="w-full">
                            <div className="flex flex-col items-stretch gap-4 sm:flex-row sm:items-start sm:justify-between">
                              <div className="flex items-start gap-3">
                                <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] text-[var(--app-text-70)]">
                                  <FileText className="h-5 w-5" strokeWidth={2.25} />
                                </div>
                                <div className="min-w-0">
                                  <div className="text-[15px] font-bold text-[var(--app-text-85)]">
                                    Contrato de matrícula
                                  </div>
                                  <div className="mt-0.5 text-[12px] text-[var(--app-text-60)]">
                                    Documento do aluno referente ao processo de matrícula recorrente.
                                  </div>
                                </div>
                              </div>
                              {pdfUrlRaw ? (
                                <a
                                  href={pdfUrlRaw}
                                  target="_blank"
                                  rel="noreferrer noopener"
                                  className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-5 text-[13px] font-semibold text-[var(--app-text-85)] transition hover:bg-[var(--app-hover)] sm:w-auto"
                                >
                                  <ExternalLink className="h-4 w-4 shrink-0" />
                                  Baixar PDF
                                </a>
                              ) : null}
                            </div>

                            <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2">
                              <div className="rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 py-3">
                                <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--app-text-60)]">
                                  Status
                                </div>
                                <div className="mt-1 text-[14px] font-semibold text-[var(--app-text-85)]">
                                  {statusBadge ? statusBadge.label : "Não iniciado"}
                                </div>
                              </div>
                              <div className="rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 py-3">
                                <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--app-text-60)]">
                                  Assinado em
                                </div>
                                <div className="mt-1 text-[14px] font-semibold text-[var(--app-text-85)]">
                                  {signedAtNice || "—"}
                                </div>
                              </div>
                            </div>
                          </div>
                        );
                      })()}
                    </div>
                  ) : null}

                  {/* ============== OBSERVAÇÕES ============== */}
                  {activeTab === "observacoes" ? (
                    <div className="w-full">
                      <div className="overflow-hidden rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] p-5 shadow-none">
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-center gap-2">
                            <Pencil className="h-5 w-5 text-[var(--app-text-70)]" />
                            <div className="text-[15px] font-bold text-[var(--app-text-85)]">
                              Observações internas
                            </div>
                          </div>
                        </div>
                        <textarea
                          value={observacoesDraft}
                          onChange={(e) => setObservacoesDraft(e.target.value)}
                          rows={10}
                          placeholder="Adicione anotações sobre esse registro (só visíveis para o atendimento)..."
                          className="mt-4 min-h-[160px] w-full rounded-xl border border-[var(--app-border)] !bg-[var(--app-solid-surface-2)] px-4 py-3 text-[14px] font-medium leading-relaxed text-[var(--app-text-85)] placeholder:text-[var(--app-text-45)] focus:border-[var(--app-accent-color)]/35 focus:ring-0 outline-none resize-none"
                        />
                        <div className="mt-4 flex justify-end">
                          <button
                            type="button"
                            onClick={() => void handleSaveObservacoes()}
                            disabled={observacoesSaving || observacoesDraft === String((sl as any).internal_notes ?? "").trim()}
                            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-5 text-[13px] font-semibold text-[var(--app-text-85)] hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-60"
                          >
                            {observacoesSaving ? <RefreshCw className="h-4 w-4 animate-spin" /> : null}
                            Salvar observações
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : null}
                </div>
              </>
            );
          })()}
        </section>
      </div>

      {/* =========================================================================
          MODAL MOBILE: Detalhe do registro (abre ao clicar em item da lista!)
          Desktop (≥1201px): NUNCA ABRE (section esta visivel do lado esquerdo!)
          ========================================================================= */}
      <AppModal
        open={showMobileLeadModal}
        onClose={() => setShowMobileLeadModal(false)}
        size="xl"
        fullScreenOnMobile={true}
        position="center"
        zIndexClass="z-[400]"
      >
        {/* Renderiza o MESMO conteúdo da section desktop! (via callback identico, não duplicado de propósito) */}
        {(() => {
          if (!selectedLead) {
            return (
              <div className="flex min-h-[420px] w-full items-center justify-center">
                <div className="text-center px-6 max-w-md">
                  <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[rgba(234,88,12,0.15)]">
                    <UserRound className="h-6 w-6 text-[#9a3412]" />
                  </div>
                  <h3 className="mt-4 text-lg font-bold text-[var(--app-text-85)]">
                    Selecione um registro
                  </h3>
                  <p className="mt-2 text-[13px] text-[var(--app-text-60)]">
                    Clique em qualquer registro na lista para ver os detalhes, agendamentos, link de matrícula e mais.
                  </p>
                </div>
              </div>
            );
          }
          const sl = selectedLead;
          const statusMeta = buildRecurringMetaForVisaoGeral(sl);
          const expMeta = buildExperimentalMetaForList(sl);
          return (
            <div className="h-full max-h-full overflow-auto flex w-full flex-col gap-0">
              {/* HEADER DO LEAD — MODAL MOBILE */}
              <div className="flex shrink-0 flex-col gap-4 pt-1">
                {/* MOBILE (< sm): X no CANTO SUPERIOR DIREITO (layout centralizado) */}
                <div className="flex sm:hidden shrink-0 items-start justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedLeadId(null);
                      setShowMobileLeadModal(false);
                    }}
                    className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] text-[var(--app-text-70)] hover:bg-[var(--app-hover)]"
                    aria-label="Fechar"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                {/* MOBILE (< sm): CONTEÚDO CENTRALIZADO. DESKTOP (sm+): layout lateral original */}
                <div className="flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between">
                  <div className="flex flex-col items-center gap-4 text-center min-w-0 sm:flex-row sm:items-start sm:justify-start sm:text-left">
                    <div className={getAvatarColorClassesForLead(sl, { size: "big", isSelected: true })}>
                      {buildInitials(sl.full_name)}
                    </div>

                    <div className="min-w-0 flex-1 w-full">
                      <h2 className="truncate text-[20px] font-bold leading-tight text-[var(--app-text-85)] sm:text-[22px]">
                        {sl.full_name?.trim() || "Sem nome"}
                      </h2>
                      <div className="mt-2 flex flex-col items-center justify-center gap-2 sm:flex-row sm:items-center sm:justify-start sm:flex-wrap">
                        <span className="truncate text-[13px] font-semibold text-[var(--app-text-80)] sm:text-[14px]">
                          📞 {sl.phone?.trim() ? applyPhoneMask(sl.phone) : "Sem telefone"}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleCopyPhone(sl)}
                          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-3 text-[11px] font-semibold text-[var(--app-text-70)] hover:bg-[var(--app-hover)]"
                        >
                          <Copy className="h-3.5 w-3.5" />
                          Copiar
                        </button>
                      </div>
                      <div className="mt-1 text-[13px] font-medium text-[var(--app-text-60)] sm:text-[14px] sm:font-semibold">
                        Criado em: {formatAtendimentoDateTime(sl.created_at)}
                      </div>
                      {(() => {
                        const stepRaw = Number((sl as any)?.recurring_registration_step ?? NaN);
                        const hasStep = Number.isFinite(stepRaw) && stepRaw >= 1;
                        const hasPass =
                          Boolean((sl as any)?.recurring_registration_password) ||
                          Boolean(String((sl as any)?.signup_password_raw_temp ?? "").trim());
                        const payRaw = String((sl as any)?.recurring_payment_status ?? (sl as any)?.payment_status ?? "").trim().toLowerCase();
                        const fsRaw = String((sl as any)?.funnel_stage ?? "").trim().toLowerCase();
                        const sRaw = String((sl as any)?.status ?? "").trim().toLowerCase();
                        const payConfirmedGlobal =
                          payRaw === "confirmado" ||
                          payRaw === "pago" ||
                          payRaw === "aprovado" ||
                          payRaw === "confirmada" ||
                          payRaw === "matricula_confirmada" ||
                          fsRaw === "pagamento_confirmado" ||
                          sRaw === "pagamento_confirmado" ||
                          sRaw === "matriculado" ||
                          sRaw === "aluno" ||
                          fsRaw === "contrato_assinado" ||
                          sRaw === "contrato_assinado" ||
                          Boolean((sl as any)?.enrollment_number);
                        const recurringTrulyStarted = hasStep || hasPass || payConfirmedGlobal;
                        if (!recurringTrulyStarted) return null;
                        const enrollment = String((sl as any)?.enrollment_number ?? "").trim();
                        if (!enrollment) return null;
                        return (
                          <div className="mt-1 inline-flex w-max max-w-full items-center gap-1.5 rounded-full border border-[#2563eb]/30 bg-[rgba(37,99,235,0.08)] px-3 py-1 text-[12px] font-bold text-[#1e3a8a] sm:text-[13px]">
                            <FileText className="h-3.5 w-3.5 shrink-0" strokeWidth={2.25} />
                            <span className="truncate">Matrícula nº {enrollment}</span>
                            <button
                              type="button"
                              onClick={() => void handleCopyEnrollmentNumber(sl)}
                              className="inline-flex h-5 shrink-0 items-center justify-center rounded-full border border-[#2563eb]/25 bg-white/60 px-2 text-[10px] font-bold uppercase tracking-wide text-[#1d4ed8] transition hover:bg-white/80"
                              title="Copiar matrícula"
                            >
                              Copiar
                            </button>
                          </div>
                        );
                      })()}
                    </div>
                  </div>

                  {/* MOBILE (< sm): botões Editar/Excluir OCUPAM TUDO centralizados lado a lado (X já tá no topo direito!) */}
                  {/* DESKTOP (sm+): 3 botões Editar/Excluir/X lado a lado normal */}
                  <div className="flex w-full shrink-0 items-center justify-center gap-2 sm:justify-end overflow-x-auto overflow-y-visible overscroll-contain sm:w-auto sm:overflow-visible">
                    {(() => {
                      const groupCardState = deriveExperimentalGroupCardState({
                        lead: sl,
                        settingsEnabled: Boolean(experimentalGroupSettings?.enabled),
                      });
                      const isStudentLead = isLeadMatriculaConcluida(sl);
                      const groupShortcutLocked = groupCardState.disabled;
                      return (
                        <button
                          type="button"
                          aria-label="Selecionar aula em grupo"
                          aria-pressed={isLeadMarkedForExperimentalGroup(sl)}
                          onClick={() => {
                            if (groupShortcutLocked) return;
                            void handleOpenExperimentalGroupModal(sl);
                          }}
                          disabled={groupShortcutLocked}
                          className={[
                            "inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border transition-all shadow-none disabled:cursor-not-allowed disabled:opacity-60",
                            groupShortcutLocked
                              ? "border-[var(--app-border)] bg-[var(--app-solid-surface)] text-[var(--app-text-45)]"
                              : isLeadMarkedForExperimentalGroup(sl)
                                ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-700 hover:bg-emerald-500/20"
                                : "border-[var(--app-border)] bg-[var(--app-solid-surface)] text-[var(--app-text-75)] hover:bg-[var(--app-hover)]",
                          ].join(" ")}
                          title={
                            groupShortcutLocked
                              ? groupCardState.disabled
                                ? groupCardState.reasons[0] ?? "Turma em grupo indisponível."
                                : "Esse registro já possui aula experimental agendada."
                              : isStudentLead
                                ? "Selecionar este aluno para turma recorrente em grupo"
                                : "Selecionar este registro para aula experimental em grupo"
                          }
                        >
                          <Users className="h-5 w-5" strokeWidth={1.75} />
                        </button>
                      );
                    })()}
                    <button
                      type="button"
                      onClick={() => handleOpenEditSelected()}
                      className="inline-flex h-10 shrink-0 flex-1 sm:flex-none items-center justify-center gap-2 rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-4 text-[13px] font-semibold text-[var(--app-text-85)] hover:bg-[var(--app-hover)] sm:flex-none"
                    >
                      <Pencil className="h-4 w-4" />
                      Editar
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteSelected()}
                      disabled={deletingSelectedLoading}
                      className="inline-flex h-10 shrink-0 flex-1 sm:flex-none items-center justify-center gap-2 rounded-full transition-all bg-[var(--app-btn-primary-bg)] !text-[var(--app-btn-primary-fg)] shadow-none px-4 text-[13px] font-semibold disabled:opacity-60"
                      aria-label="Excluir"
                    >
                      <Trash2 className="h-4 w-4" />
                      Excluir
                    </button>
                    {/* X só visível em DESKTOP (sm+). No mobile já tá no topo direito! */}
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedLeadId(null);
                        setShowMobileLeadModal(false);
                      }}
                      className="hidden sm:inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] text-[var(--app-text-70)] hover:bg-[var(--app-hover)]"
                      aria-label="Fechar"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              </div>

              {/* TABS — MODAL MOBILE (shrink-0 sempre fixo) */}
              {/*
                  MOBILE (< sm): SEGMENTED CONTROL (pills com 4 abas lado a lado),
                  SEM setas, SEM overlap, SEM overflow-x — bonito, centralizado, responsivo.
                  DESKTOP (sm+): scroll horizontal com setas laranjas overlap (mantém anterior).
              */}
              <div className="mt-6 border-b border-[var(--app-border)] shrink-0 relative px-4 py-3 sm:px-0 sm:py-0">
                {/* MOBILE (< sm): segmented control SÓ ÍCONES (sem label, economiza espaço) */}
                <div className="flex sm:hidden w-full items-center gap-1.5 rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] p-1.5">
                  {LEAD_DETAILS_TABS.map((tab) => {
                    const isActive = tab.id === activeTab;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setActiveTab(tab.id)}
                        className={[
                          "group inline-flex min-h-[40px] min-w-0 flex-1 shrink-0 items-center justify-center rounded-xl transition-all",
                          isActive
                            ? "bg-[var(--app-solid-surface)] text-[#9a3412] shadow-sm ring-1 ring-[var(--app-border)]"
                            : "bg-transparent text-[var(--app-text-60)] hover:text-[var(--app-text-85)]",
                        ].join(" ")}
                        title={tab.label}
                        aria-label={tab.label}
                      >
                        <span className="shrink-0">{tab.icon}</span>
                      </button>
                    );
                  })}
                </div>

                {/* DESKTOP (sm+): setas overlap + scroll horizontal */}
                <div className="hidden sm:block">
                  {mobileTabsCanLeft ? (
                    <button
                      type="button"
                      onClick={() => scrollTabsBy(tabsScrollMobileRef.current, -1, setMobileTabsCanLeft, setMobileTabsCanRight)}
                      className="absolute left-0 top-1/2 z-10 inline-flex h-10 w-10 -translate-y-1/2 shrink-0 items-center justify-center rounded-full transition-all bg-[var(--app-btn-primary-bg)] !text-[var(--app-btn-primary-fg)] shadow-none shadow-[0_0_0_6px_var(--app-solid-surface)] disabled:opacity-60"
                      aria-label="Tabs anteriores"
                    >
                      <ChevronLeft className="h-4 w-4" />
                    </button>
                  ) : null}
                  {mobileTabsCanRight ? (
                    <button
                      type="button"
                      onClick={() => scrollTabsBy(tabsScrollMobileRef.current, +1, setMobileTabsCanLeft, setMobileTabsCanRight)}
                      className="absolute right-0 top-1/2 z-10 inline-flex h-10 w-10 -translate-y-1/2 shrink-0 items-center justify-center rounded-full transition-all bg-[var(--app-btn-primary-bg)] !text-[var(--app-btn-primary-fg)] shadow-none shadow-[0_0_0_6px_var(--app-solid-surface)] disabled:opacity-60"
                      aria-label="Próximas tabs"
                    >
                      <ChevronRight className="h-4 w-4" />
                    </button>
                  ) : null}
                  <div
                    ref={tabsScrollMobileRef}
                    onScroll={(e) => updateTabsArrowsState(e.currentTarget as HTMLDivElement, setMobileTabsCanLeft, setMobileTabsCanRight)}
                    className="-mb-px flex items-center gap-5 sm:gap-6 overflow-x-auto scrollbar-hide px-4"
                  >
                    {LEAD_DETAILS_TABS.map((tab) => {
                      const isActive = tab.id === activeTab;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => setActiveTab(tab.id)}
                          className={[
                            "group inline-flex shrink-0 items-center gap-2 border-b-2 px-1 pb-4 text-[13px] font-semibold transition-colors sm:text-[14px]",
                            isActive
                              ? "border-[#ea580c] !text-[#9a3412]"
                              : "border-transparent text-[var(--app-text-60)] hover:text-[var(--app-text-85)]",
                          ].join(" ")}
                        >
                          {tab.icon}
                          {tab.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* CONTEUDO TABS — MODAL MOBILE: scroll natural dentro do panel (overflow-y-auto do AppModal fullscreen!) */}
              <div className="flex-1 min-h-0 pt-6">
                {/* ============== VISÃO GERAL ============== */}
                {activeTab === "visao_geral" ? (
                  <div className="grid w-full grid-cols-1 gap-4">
                    {/* CARD 1: Informações */}
                    <div className="overflow-hidden rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] p-5 shadow-none">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-2">
                          <UserRound className="h-5 w-5 text-[var(--app-text-70)]" />
                          <div className="text-[15px] font-bold text-[var(--app-text-85)]">
                            Informações
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleOpenEditLocationSelected()}
                          className="inline-flex h-11 min-h-[44px] items-center justify-center gap-2 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-3.5 text-[12px] font-semibold text-[var(--app-text-85)] hover:bg-[var(--app-hover)] active:scale-[0.98] touch-manipulation"
                        >
                          <Pencil className="h-3.5 w-3.5 shrink-0" />
                          Editar
                        </button>
                      </div>
                      <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                        {[
                          { label: "Cidade", value: (sl as any).city ?? null },
                          { label: "Estado", value: (sl as any).state ?? null },
                          { label: "País", value: (sl as any).country ?? null },
                          { label: "Fuso horário", value: deriveLeadEffectiveTimeZone(sl) ?? null },
                        ].map(({ label, value }) => (
                          <div key={label}>
                            <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--app-text-60)]">
                              {label}
                            </div>
                            <div className="mt-1 text-[14px] font-semibold text-[var(--app-text-85)]">
                              {value || "-"}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* CARD 2: Link de Matrícula OU Painel do aluno */}
                    {(() => {
                      const concl = isLeadMatriculaConcluida(sl);
                      const displayUrl = concl ? buildStudentDashboardUrl(sl) : buildRecurringClassUrl(sl);
                      const copyAction = () => {
                        if (concl) {
                          void navigator.clipboard?.writeText(displayUrl).then(() => modalToast.success("Link do painel do aluno copiado.")).catch(() => modalToast.error("Falha ao copiar link."));
                          return;
                        }
                        handleCopyMatriculaLink(sl);
                      };
                      const openAction = () => {
                        if (concl) {
                          window.open(displayUrl, "_blank", "noopener,noreferrer");
                          return;
                        }
                        handleOpenMatriculaLink(sl);
                      };
                      return (
                        <div className="overflow-hidden rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] p-5 shadow-none">
                          <div className="flex items-start justify-between gap-3">
                            <div className="flex items-center gap-2">
                              <ExternalLink className="h-5 w-5 text-[var(--app-text-70)]" />
                              <div className="text-[15px] font-bold text-[var(--app-text-85)]">
                                {concl ? "Painel do aluno" : "Link de Matrícula"}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={handleOpenEditSenha}
                              className="inline-flex h-11 min-h-[44px] items-center justify-center gap-2 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-3.5 text-[12px] font-semibold text-[var(--app-text-85)] hover:bg-[var(--app-hover)] active:scale-[0.98] touch-manipulation"
                            >
                              <Pencil className="h-3.5 w-3.5 shrink-0" />
                              Editar senha
                            </button>
                          </div>
                          <div className="mt-4">
                            <div className="relative overflow-hidden rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] pr-12">
                              <div className="min-h-[44px] w-full truncate px-4 py-3 text-[13px] font-semibold text-[var(--app-text-85)]">
                                {displayUrl}
                              </div>
                              <button
                                type="button"
                                onClick={copyAction}
                                className="absolute right-1.5 top-1/2 inline-flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-lg bg-[var(--app-solid-surface)] border border-[var(--app-border)] text-[var(--app-text-75)] hover:bg-[var(--app-hover)]"
                                aria-label="Copiar link"
                              >
                                <Copy className="h-4 w-4" />
                              </button>
                            </div>
                          </div>
                          <div className="mt-4 grid grid-cols-2 gap-3">
                            <button
                              type="button"
                              onClick={openAction}
                              className={[
                                "inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl px-4 text-[13px] font-semibold !text-white shadow-none transition",
                                concl
                                  ? "bg-sky-600 hover:bg-sky-500"
                                  : "bg-emerald-600 hover:bg-emerald-500",
                              ].join(" ")}
                            >
                              <ExternalLink className="h-4 w-4" />
                              {concl ? "Abrir painel" : "Abrir matrícula"}
                            </button>
                            <button
                              type="button"
                              onClick={copyAction}
                              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-4 text-[13px] font-semibold text-[var(--app-text-85)] hover:bg-[var(--app-hover)]"
                            >
                              <Copy className="h-4 w-4" />
                              {concl ? "Copiar painel" : "Copiar link"}
                            </button>
                          </div>
                        </div>
                      );
                    })()}

                    {/* CARD 3: Status */}
                    <div className="overflow-hidden rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] p-5 shadow-none">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-2">
                          <div className="h-5 w-5 text-[var(--app-text-70)]">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5">
                              <path d="M3 3v18h18" />
                              <path d="M7 14l4-4 4 4 5-5" />
                            </svg>
                          </div>
                          <div className="text-[15px] font-bold text-[var(--app-text-85)]">
                            Status
                          </div>
                        </div>
                        {statusMeta?.title === "Falta confirmar pagamento" ? (
                          <button
                            type="button"
                            onClick={() => void handleConfirmPayment(sl)}
                            disabled={confirmingPayment}
                            className="inline-flex h-7 shrink-0 items-center justify-center rounded-full border border-[#2563eb]/30 bg-[rgba(37,99,235,0.12)] px-3 text-[11px] font-bold uppercase tracking-wide text-[#1d4ed8] shadow-none transition hover:bg-[rgba(37,99,235,0.18)] disabled:cursor-not-allowed disabled:opacity-65"
                          >
                            {confirmingPayment ? "Confirmando..." : "Confirmar pagamento"}
                          </button>
                        ) : null}
                      </div>
                      {(() => {
                        if (!statusMeta) {
                          return (
                            <div className="mt-4 rounded-xl border border-emerald-500/35 bg-emerald-500/15 px-4 py-3">
                              <div className="font-semibold text-emerald-800">
                                Dados básicos coletados
                              </div>
                              <div className="mt-0.5 text-[13px] text-emerald-700/90">
                                Nenhum passo pendente nessa etapa.
                              </div>
                            </div>
                          );
                        }
                        if (statusMeta.tone === "success" || statusMeta.tone === "info" || statusMeta.tone === "default") {
                          return (
                            <>
                              <div className="mt-4 rounded-xl border border-[#2563eb]/35 bg-[rgba(37,99,235,0.12)] px-4 py-3">
                                <div className="font-semibold text-[#1e3a8a]">
                                  {statusMeta.title}
                                </div>
                                <div className="mt-0.5 text-[13px] text-[#1d4ed8]/80">
                                  {statusMeta.body}
                                </div>
                              </div>
                            </>
                          );
                        }
                        return (
                          <div className="mt-4 rounded-xl border border-[rgba(234,88,12,0.35)] bg-[rgba(234,88,12,0.14)] px-4 py-3">
                            <div className="flex items-start gap-3">
                              <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#ea580c]/20">
                                <AlertCircle className="h-5 w-5 text-[#9a3412]" />
                              </div>
                              <div className="min-w-0">
                                <div className="font-semibold !text-[#9a3412]">
                                  {statusMeta.title}
                                </div>
                                <div className="mt-0.5 text-[13px] text-[#9a3412]/80">
                                  {statusMeta.body}
                                </div>
                              </div>
                            </div>
                          </div>
                        );
                      })()}
                    </div>

                    {/* CARD 4: Próxima aula */}
                    <div className={
                      "overflow-hidden rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] p-5 shadow-none transition-opacity " +
                      (bookingLocationOk
                        ? ""
                        : "opacity-50 pointer-events-none select-none cursor-not-allowed")
                    }>
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-2">
                          <CalendarIcon className="h-5 w-5 text-[var(--app-text-70)]" />
                          <div className="text-[15px] font-bold text-[var(--app-text-85)]">
                            Próxima aula
                          </div>
                        </div>
                        {(() => {
                          const lead = selectedLead as any;
                          const rrcs = String((lead as any)?.recurring_registration_step ?? "").trim();
                          const rrcsNum = rrcs !== "" && !Number.isNaN(Number(rrcs)) ? Number(rrcs) : (((lead as any)?.recurring_registration_step as number) ?? 0);
                          const isRecurringConcluded = isLeadMatriculaConcluida(lead);
                          const hasStep = typeof rrcsNum === "number" && rrcsNum > 0;
                          const hasRecurringPass =
                            typeof (lead as any)?.recurring_registration_password === "string" &&
                            String((lead as any).recurring_registration_password).trim().length >= 4;
                          const hasLegacyTempPass =
                            typeof (lead as any)?.signup_password_raw_temp === "string" &&
                            String((lead as any).signup_password_raw_temp).trim().length >= 4;
                          const cadastroOuConcluido = hasStep || hasRecurringPass || hasLegacyTempPass || isRecurringConcluded;

                          const hasExp = hasActiveExperimentalDisplaySignal(lead);
                          const weekdayRaw = String(lead?.recurring_weekday ?? "").trim();
                          const timeRaw = String(lead?.recurring_start_time ?? "").trim();
                          const freqRaw = String(lead?.recurring_frequency ?? "").trim();
                          const hasRec = Boolean(weekdayRaw || timeRaw || freqRaw);
                          // REGRA DE PRECEDENCIA 100% IGUAL AO AVATAR + DESKTOP:
                          // PASSOU DO CADASTRO INICIAL OU JA CONCLUIU -> SEMPRE AZUL "Recorrente" e nunca "Experimental".
                          if (cadastroOuConcluido) {
                            return (
                              <div className="inline-flex h-7 shrink-0 items-center justify-center rounded-full border border-[#2563eb]/30 bg-[rgba(37,99,235,0.12)] px-3 text-[11px] font-bold uppercase tracking-wide text-[#1d4ed8]">
                                Recorrente
                              </div>
                            );
                          }
                          const isExpFirst = !hasRec && hasExp;
                          const isRecFirst = hasRec && !hasExp;
                          if (isExpFirst) return (
                            <div className="inline-flex h-7 shrink-0 items-center justify-center rounded-full border border-emerald-500/35 bg-emerald-500/10 px-3 text-[11px] font-bold uppercase tracking-wide text-emerald-700">
                              Experimental
                            </div>
                          );
                          if (isRecFirst) return (
                            <div className="inline-flex h-7 shrink-0 items-center justify-center rounded-full border border-[#ea580c]/30 bg-[rgba(234,88,12,0.12)] px-3 text-[11px] font-bold uppercase tracking-wide text-[#9a3412]">
                              Recorrente
                            </div>
                          );
                          if (hasExp && hasRec) return (
                            <div className="inline-flex h-7 shrink-0 items-center justify-center rounded-full border border-emerald-500/35 bg-emerald-500/10 px-3 text-[11px] font-bold uppercase tracking-wide text-emerald-700">
                              Experimental
                            </div>
                          );
                          return null;
                        })()}
                      </div>
                      {(() => {
                        const lead = selectedLead as any;
                        const rrcs = String(lead?.recurring_registration_step ?? "").trim();
                        const rrcsNum = rrcs !== "" && !Number.isNaN(Number(rrcs)) ? Number(rrcs) : (((lead as any)?.recurring_registration_step as number) ?? 0);
                        const isConcluded = isLeadMatriculaConcluida(selectedLead);
                        const hasStep = typeof rrcsNum === "number" && rrcsNum > 0;
                        const hasRecurringPass =
                          typeof (lead as any)?.recurring_registration_password === "string" &&
                          String((lead as any).recurring_registration_password).trim().length >= 4;
                        const hasLegacyTempPass =
                          typeof (lead as any)?.signup_password_raw_temp === "string" &&
                          String((lead as any).signup_password_raw_temp).trim().length >= 4;
                        const cadastroOuConcluido = hasStep || hasRecurringPass || hasLegacyTempPass || isConcluded;
                        const pendingRecurringScheduleMeta = buildRecurringPendingScheduleCardMeta(selectedLead);

                        if (cadastroOuConcluido) {
                          const wd = String(lead?.recurring_class_weekday_label ?? lead?.recurring_class_weekday ?? "").trim();
                          const tm = String(lead?.recurring_class_lead_time ?? lead?.recurring_class_professor_time ?? "").trim();
                          const st = String(lead?.recurring_class_status ?? "").trim();
                          const rcsLabelFn = (raw: string) => {
                            const n = raw.toLowerCase().trim();
                            if (n === "cadastro_plataforma_pendente") return "Cadastro de matrícula incompleto";
                            return raw;
                          };
                          const hasAny = Boolean(wd || tm || st);
                          const nextOcc = (() => {
                            try { return buildRecurringNextOccurrenceNiceLabel(selectedLead); } catch { return null; }
                          })();
                          const recurringInfo = (() => {
                            try { return buildRecurringScheduleDisplayInfo(selectedLead); } catch { return null; }
                          })();
                          if (isConcluded) {
                            return (
                              <>
                                <div className="mt-4 flex items-start gap-3 rounded-xl border border-[#2563eb]/35 bg-[rgba(37,99,235,0.12)] px-4 py-3">
                                  <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#2563eb]/20 text-[#1d4ed8]">
                                    <RefreshCw className="h-5 w-5" />
                                  </div>
                                  <div className="min-w-0">
                                    <div className="font-semibold text-[#1e3a8a] truncate">
                                      {(() => {
                                        const parts: string[] = [];
                                        if (nextOcc?.weekdayWithDate) parts.push(`${nextOcc.weekdayWithDate}`);
                                        else if (wd) parts.push(`${wd}`);
                                        if (nextOcc?.time) parts.push(`às ${nextOcc.time.replace(/h$/i, "")}`);
                                        else if (tm) parts.push(`às ${tm}`);
                                        if (parts.length === 0 && st) parts.push(`${rcsLabelFn(st)}`);
                                        if (parts.length === 0) return "Aulas recorrentes ativas.";
                                        return `${parts.join(" ")} (semanal)`;
                                      })()}
                                    </div>
                                    <div className="mt-0.5 text-[13px] text-[#1d4ed8]/80">
                                      Matrícula confirmada. Aulas recorrentes semanais para este aluno.
                                    </div>
                                  </div>
                                </div>
                                <div className="mt-4 flex justify-end gap-2">
                                  <button
                                    type="button"
                                    onClick={() => handleOpenRecurringInfo(selectedLead)}
                                    className="inline-flex h-10 items-center justify-center gap-2 rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-4 text-[13px] font-semibold text-[var(--app-text-85)] hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-55"
                                    disabled={!recurringInfo}
                                    title={!recurringInfo ? "Dados do horário recorrente indisponíveis." : undefined}
                                  >
                                    <Info className="h-4 w-4" />
                                    Mais informações
                                  </button>
                                </div>
                              </>
                            );
                          }
                          if (hasAny) {
                            if (pendingRecurringScheduleMeta) {
                              return (
                                <div className="mt-4 flex items-start gap-3 rounded-xl border border-[#2563eb]/35 bg-[rgba(37,99,235,0.12)] px-4 py-3">
                                  <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#2563eb]/20 text-[#1d4ed8]">
                                    <RefreshCw className="h-5 w-5" />
                                  </div>
                                  <div className="min-w-0">
                                    <div className="font-semibold text-[#1e3a8a] truncate">
                                      {pendingRecurringScheduleMeta.title}
                                    </div>
                                    <div className="mt-0.5 text-[13px] text-[#1d4ed8]/80">
                                      {pendingRecurringScheduleMeta.body}
                                    </div>
                                  </div>
                                </div>
                              );
                            }
                            return (
                              <>
                                <div className="mt-4 flex items-start gap-3 rounded-xl border border-[#2563eb]/35 bg-[rgba(37,99,235,0.12)] px-4 py-3">
                                  <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#2563eb]/20 text-[#1d4ed8]">
                                    <RefreshCw className="h-5 w-5" />
                                  </div>
                                  <div className="min-w-0">
                                    <div className="font-semibold text-[#1e3a8a] truncate">
                                      {(() => {
                                        const parts: string[] = [];
                                        if (nextOcc?.weekdayWithDate) parts.push(`${nextOcc.weekdayWithDate}`);
                                        else if (wd) parts.push(`${wd}`);
                                        if (nextOcc?.time) parts.push(`às ${nextOcc.time.replace(/h$/i, "")}`);
                                        else if (tm) parts.push(`às ${tm}`);
                                        if (parts.length === 0 && st) parts.push(`${rcsLabelFn(st)}`);
                                        if (parts.length === 0) return "Aula recorrente cadastrada.";
                                        return parts.join(" ");
                                      })()}
                                    </div>
                                    <div className="mt-0.5 text-[13px] text-[#1d4ed8]/80">
                                      Dia e horário escolhidos no link de matrícula.
                                    </div>
                                  </div>
                                </div>
                                <div className="mt-4 flex justify-end gap-2">
                                  <button
                                    type="button"
                                    onClick={() => handleOpenRecurringInfo(selectedLead)}
                                    className="inline-flex h-10 items-center justify-center gap-2 rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-4 text-[13px] font-semibold text-[var(--app-text-85)] hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-55"
                                    disabled={!recurringInfo}
                                    title={!recurringInfo ? "Dados do horário recorrente indisponíveis." : undefined}
                                  >
                                    <Info className="h-4 w-4" />
                                    Mais informações
                                  </button>
                                </div>
                              </>
                            );
                          }
                          return (
                            <div className="mt-4 flex items-start gap-3 rounded-xl border border-[#2563eb]/35 bg-[rgba(37,99,235,0.1)] px-4 py-3">
                              <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#2563eb]/20 text-[#1d4ed8]">
                                <CalendarIcon className="h-5 w-5" />
                              </div>
                              <div className="min-w-0">
                                <div className="font-semibold text-[#1e3a8a] truncate">
                                  Aguardando agendamento recorrente
                                </div>
                                <div className="mt-0.5 text-[13px] text-[#1d4ed8]/80">
                                  O aluno iniciou o cadastro no link de matrícula. Quando ele concluir as etapas de dia/horário no link, os dados das aulas recorrentes aparecerão aqui automaticamente.
                                </div>
                              </div>
                            </div>
                          );
                        }

                        // ================== FLUXO EXPERIMENTAL (sem cadastro recorrente iniciado) ==================
                        const expBestBooking =
                          (selectedLead as any)?.latest_experimental_class_booking ??
                          (selectedLead as any)?.experimental_class_booking ??
                          (selectedLead as any)?.future_experimental_class_booking;
                        const expSelectedLeadIsGroupAssigned =
                          isLeadAssignedToExperimentalGroup(selectedLead);
                        const expEffectiveStatus = String(
                          (expBestBooking as any)?.status ??
                            (selectedLead as any)?.experimental_class_booking_status ??
                            (selectedLead as any)?.experimental_class_status ??
                            "",
                        )
                          .trim()
                          .toLowerCase();
                        const expCancelled = expEffectiveStatus === "cancelled";
                        if (expCancelled) {
                          return (
                            <>
                              <div className="mt-4 flex items-start gap-3 rounded-xl border border-red-500/35 bg-red-500/10 px-4 py-3">
                                <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-red-500/20 text-red-700">
                                  <CalendarIcon className="h-5 w-5" />
                                </div>
                                <div className="min-w-0">
                                  <div className="font-semibold text-red-800 truncate">
                                    {(() => {
                                      const label = String(expMeta.label ?? "").trim();
                                      if (!label) return "Aula cancelada";
                                      if (label.toLowerCase().startsWith("aula em:")) {
                                        return "Aula cancelada em:" + label.slice("aula em:".length);
                                      }
                                      return label.replace(/^Aula em:\s*/i, "Aula cancelada em: ");
                                    })()}
                                  </div>
                                  <div className="mt-0.5 text-[13px] text-red-700/80">
                                    Horário cancelado.
                                  </div>
                                </div>
                              </div>
                              {!expSelectedLeadIsGroupAssigned ? (
                                <div className="mt-4 flex justify-end">
                                  <button
                                    type="button"
                                    onClick={() => handleOpenExperimentalBooking(selectedLead)}
                                    className="inline-flex h-10 items-center justify-center gap-2 rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-4 text-[13px] font-semibold text-[var(--app-text-85)] hover:bg-[var(--app-hover)]"
                                    title="Reagendar esta aula experimental."
                                  >
                                    <Plus className="h-4 w-4" />
                                    Reagendar
                                  </button>
                                </div>
                              ) : null}
                            </>
                          );
                        }
                        if (expMeta.tone === "success") {
                          const sl = selectedLead;
                          return (
                            <>
                              <div className="mt-4 flex items-start gap-3 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-3">
                                <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/20 text-emerald-700">
                                  <CalendarIcon className="h-5 w-5" />
                                </div>
                                <div className="min-w-0">
                                  <div className="font-semibold text-emerald-800 truncate">
                                    {expMeta.label}
                                  </div>
                                  <div className="mt-0.5 text-[13px] text-emerald-700/80">
                                    Horário confirmado para o registro.
                                  </div>
                                </div>
                              </div>
                              <div className="mt-4 flex justify-end gap-2">
                                <button
                                  type="button"
                                  onClick={() => handleOpenExpInfo(selectedLead)}
                                  className="inline-flex h-10 items-center justify-center gap-2 rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-4 text-[13px] font-semibold text-[var(--app-text-85)] hover:bg-[var(--app-hover)]"
                                >
                                  <Info className="h-4 w-4" />
                                  Mais informações
                                </button>
                                {!expSelectedLeadIsGroupAssigned ? (
                                  <button
                                    type="button"
                                    onClick={() => handleOpenExperimentalBooking(selectedLead)}
                                    className="inline-flex h-10 items-center justify-center gap-2 rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-4 text-[13px] font-semibold text-[var(--app-text-85)] hover:bg-[var(--app-hover)]"
                                    title="Reagendar esta aula experimental."
                                  >
                                    <Plus className="h-4 w-4" />
                                    Reagendar
                                  </button>
                                ) : null}
                              </div>
                            </>
                          );
                        }
                        return (
                          <>
                            <div className="mt-4 flex items-start gap-3 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 py-3">
                              <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--app-solid-surface)] border border-[var(--app-border)] text-[var(--app-text-70)]">
                                <CalendarIcon className="h-5 w-5" />
                              </div>
                              <div className="min-w-0">
                                <div className="font-semibold text-[var(--app-text-85)]">
                                  Nenhuma aula agendada
                                </div>
                                <div className="mt-0.5 text-[13px] text-[var(--app-text-60)]">
                                  Este registro ainda não possui aulas agendadas.
                                </div>
                              </div>
                            </div>
                            <div className="mt-4 flex justify-end">
                              <button
                                type="button"
                                onClick={() => handleOpenExperimentalBooking(selectedLead)}
                                className="inline-flex h-10 items-center justify-center gap-2 rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-4 text-[13px] font-semibold text-[var(--app-text-85)] hover:bg-[var(--app-hover)]"
                              >
                                <Plus className="h-4 w-4" />
                                Agendar
                              </button>
                            </div>
                          </>
                        );
                      })()}
                    </div>
                  </div>
                ) : null}

                {/* ============== AGENDAMENTOS ============== */}
                {activeTab === "agendamentos" ? (
                  <div className="grid w-full grid-cols-1 gap-4">
                    {(() => {
                      if (showRecurringCard) {
                        const recAssigned = recurringAssignedProfessorForLead(sl);
                        const recIsGroupAssigned = isLeadAssignedToRecurringGroup(sl);
                        const recHasPhone = Boolean(String(sl?.phone ?? "").trim());
                        const recWdRaw = String((sl as any).recurring_class_weekday ?? (sl as any).recurring_class_weekday_label ?? "").trim().toLowerCase();
                        const recWdOk = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"].includes(
                          recWdRaw === "segunda" || recWdRaw === "seg" ? "mon"
                            : recWdRaw === "terça" || recWdRaw === "terca" || recWdRaw === "ter" ? "tue"
                            : recWdRaw === "quarta" || recWdRaw === "qua" ? "wed"
                            : recWdRaw === "quinta" || recWdRaw === "qui" ? "thu"
                            : recWdRaw === "sexta" || recWdRaw === "sex" ? "fri"
                            : recWdRaw === "sábado" || recWdRaw === "sabado" || recWdRaw === "sab" ? "sat"
                            : recWdRaw === "domingo" || recWdRaw === "dom" ? "sun"
                            : recWdRaw
                        );
                        const recProfTimeRaw = String((sl as any).recurring_class_professor_time ?? "").trim();
                        const recLeadTimeRaw = String((sl as any).recurring_class_lead_time ?? "").trim();
                        const recTimeOk = Boolean(recProfTimeRaw) || Boolean(recLeadTimeRaw);
                        const recSchedOk = recWdOk && recTimeOk;
                        const recPaymentConfirmed = hasLeadConfirmedPaymentForRecurringNotificationsClient(sl);
                        const recCanSendDisparo = Boolean(recPaymentConfirmed && recAssigned && recHasPhone && !recSendingNotification);
                        const recHorarioLabel = buildRecurringScheduleCardLabel(sl);
                        return (
                          <div className="relative overflow-hidden rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] p-5 shadow-none">
                            <div className="flex flex-wrap items-start justify-between gap-3">
                              <div className="flex items-center gap-2 shrink-0 min-w-[190px] max-w-full min-[1201px]:self-center">
                                <RefreshCw className="h-5 w-5 shrink-0 text-[var(--app-text-70)]" />
                                <div className="text-[15px] font-bold text-[var(--app-text-85)] truncate">
                                  {recIsGroupAssigned ? "Aula recorrente em grupo" : "Aulas recorrentes"}
                                </div>
                              </div>
                              <div className="flex flex-wrap items-stretch justify-start sm:justify-end gap-2 sm:gap-3 w-full sm:w-auto min-w-0 sm:mt-0 mt-6">
                                {!recIsGroupAssigned ? (
                                  <div className="flex w-full sm:w-auto shrink-0">
                                    <button
                                      type="button"
                                      onClick={() => void handleSendRecurringDisparo(sl)}
                                      disabled={!recCanSendDisparo}
                                      title={(() => {
                                        if (!recPaymentConfirmed) return "Confirme o pagamento pelo painel antes de disparar.";
                                        if (!recAssigned) return "Selecione o professor das aulas recorrentes antes de disparar.";
                                        if (!recHasPhone) return "Registro não possui telefone cadastrado para receber a notificação.";
                                        return "Disparar lembretes recorrentes agora.";
                                      })()}
                                      className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl transition-all bg-[#2563eb] px-5 text-[13px] font-semibold !text-white shadow-none disabled:cursor-not-allowed disabled:opacity-55 sm:w-auto"
                                    >
                                      <Zap className="h-4 w-4 shrink-0" />
                                      {recSendingNotification ? "Disparando..." : "Disparar"}
                                    </button>
                                  </div>
                                ) : null}
                                <div className="relative w-full sm:w-auto shrink-0 min-w-0 sm:max-w-[320px]">
                                  <button
                                    type="button"
                                    onClick={() => void handleOpenExperimentalGroupModal(sl)}
                                    className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 text-[13px] font-semibold text-[var(--app-text-85)] transition hover:bg-[var(--app-hover)] sm:w-auto"
                                    title="Gerenciar turma deste registro."
                                  >
                                    <Users className="h-4 w-4 shrink-0 text-[var(--app-text-65)]" />
                                    <span className="truncate">Gerenciar turma</span>
                                  </button>
                                </div>
                              </div>
                            </div>
                            {!recSchedOk ? (
                              <div className="mt-4 flex items-start gap-3 rounded-xl border border-[#2563eb]/35 bg-[rgba(37,99,235,0.10)] px-4 py-3">
                                <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#2563eb]/20 text-[#1e40af]">
                                  <RefreshCw className="h-5 w-5" />
                                </div>
                                <div className="min-w-0">
                                  <div className="font-semibold text-[#1e3a8a] truncate">
                                    {recWdOk && !recTimeOk
                                      ? "Aguardando horário recorrente"
                                      : !recWdOk && recTimeOk
                                        ? "Aguardando dia recorrente"
                                        : "Aguardando dia e horário recorrente"}
                                  </div>
                                  <div className="mt-0.5 text-[13px] text-[#1d4ed8]/80">
                                    {recWdOk && !recTimeOk
                                      ? "Após o aluno definir o horário, os dados aparecerão aqui."
                                      : !recWdOk && recTimeOk
                                        ? "Após o aluno definir o dia da semana, os dados aparecerão aqui."
                                        : "Após o aluno definir o dia e o horário, os dados aparecerão aqui."}
                                  </div>
                                </div>
                              </div>
                            ) : (
                              <div className="mt-4 flex items-start gap-3 rounded-xl border border-[#2563eb]/35 bg-[rgba(37,99,235,0.10)] px-4 py-3">
                                <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#2563eb]/20 text-[#1e40af]">
                                  <CalendarIcon className="h-5 w-5" />
                                </div>
                                <div className="min-w-0">
                                  <div className="font-semibold text-[#1e3a8a] truncate">
                                    {recHorarioLabel}
                                  </div>
                                  <div className="mt-0.5 text-[13px] text-[#1d4ed8]/80">
                                    Horário semanal recorrente salvo para o registro.
                                  </div>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      }
                      const expTone = buildExperimentalMetaForList(sl).tone;
                      if (expTone === "success") {
                        const expAssigned = experimentalAssignedProfessorForLead(sl);
                        const expIsGroupAssigned = isLeadAssignedToExperimentalGroup(sl);
                        const expUsesGroupFlow = isLeadMarkedForExperimentalGroup(sl);
                        const expSavedLink = experimentalLessonLinkForLead(sl);
                        const expHasPhone = Boolean(String(sl?.phone ?? "").trim());
                        const expBestBooking =
                          (sl as any).latest_experimental_class_booking ??
                          (sl as any).experimental_class_booking ??
                          (sl as any).future_experimental_class_booking;
                        const bk = expBestBooking as any;
                        const expEffectiveAttendance =
                          String(bk?.attendance_status ?? (sl as any).experimental_class_attendance_status ?? "").trim();
                        const expEffectiveStatus =
                          String(bk?.status ?? (sl as any).experimental_class_booking_status ?? (sl as any).experimental_class_status ?? "").trim().toLowerCase();
                        const expClassJaPassou = isExperimentalClassPast(sl);
                        const expDisparoJaFoiFeito = experimentalHasAnyDisparoConcluido(sl);
                        const expHasAttendanceStatus = Boolean(expEffectiveAttendance) || expDisparoJaFoiFeito || (expClassJaPassou && experimentalLockedProf);
                          // ============================================================
                          // REGRA ALTERADA (user: 'podera sim!' 2026-09-29):
                          //   Aula experimental cancelada agora PODE ser editada,
                          //   reagendada, professor pode ser alterado, link pode ser
                          //   salvo, disparo pode ser refeito etc.
                          //
                          //   BLOQUEIOS QUE PERMANECEM (igual ao backend):
                          //     · expHasAttendanceStatus (attendance attended/no_show OU
                          //       disparo feito OU classe passou + lockedProf)
                          //
                          //   BLOQUEIOS REMOVIDOS (agora são permitidos quando
                          //   cancelada):
                          //     · Reagendar (botão Reagendar)
                          //     · Alterar professor (botão Selecionar professor /
                          //       dropdown)
                          //     · Salvar link da aula (experimental)
                          //     · Disparar (expCanSendDisparo / expCanShowDisparar)
                          // ============================================================
                          const expBookingIsCancelled = expEffectiveStatus === "cancelled";
                          // expCanShowDisparar / expCanSendDisparo: remove a condicao
                          // expBookingIsCancelled → agora mostra dispara mesmo se
                          // cancelada (pois reagendamento sera feito e o lead precisa
                          // receber as notificacoes).
                          const expCanShowDisparar = !experimentalHasAnyDisparoConcluido(sl);
                          const expCanSendDisparo = Boolean(expAssigned && expSavedLink && expHasPhone && !expSendingNotification && !experimentalLockedProf);
                          const expLessonLinkSaveDisabled = (() => {
                            const d = experimentalLessonLinkDraft.trim();
                            if (!d && !expSavedLink) return true;
                            if (d === expSavedLink) return true;
                            // Removido: expBookingIsCancelled.
                            if (expSavingLessonLink || experimentalLockedProf) return true;
                            return false;
                          })();
                        return (
                          <div className="relative overflow-hidden rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] p-5 shadow-none">
                            <div className="flex flex-wrap items-start justify-between gap-3">
                              <div className="flex items-center gap-2 shrink-0 min-w-[190px] max-w-full min-[1201px]:self-center">
                                <CalendarIcon className="h-5 w-5 shrink-0 text-[var(--app-text-70)]" />
                                <div className="text-[15px] font-bold text-[var(--app-text-85)] truncate">
                                  {expIsGroupAssigned ? "Aula experimental em grupo" : "Aula experimental"}
                                </div>
                              </div>
                              <div className="flex flex-wrap items-stretch justify-start sm:justify-end gap-2 sm:gap-3 w-full sm:w-auto min-w-0 sm:mt-0 mt-6">
                                {!expIsGroupAssigned && expCanShowDisparar ? (
                                  <div className="flex w-full sm:w-auto shrink-0">
                                    <button
                                      type="button"
                                      onClick={() => void handleSendStudentNotificationExperimental(sl)}
                                      disabled={!expCanSendDisparo}
                                      title={(() => {
                                        if (!expSavedLink && !expAssigned) {
                                          return "Adicione o link da aula e selecione o professor antes de disparar.";
                                        }
                                        if (!expSavedLink) {
                                          return "Adicione o link da aula experimental antes de disparar a notificação.";
                                        }
                                        if (!expAssigned) {
                                          return "Selecione o professor responsável antes de disparar.";
                                        }
                                        if (!expHasPhone) {
                                          return "Registro não possui telefone cadastrado para receber a notificação.";
                                        }
                                        return "Disparar notificações agora.";
                                      })()}
                                      className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl transition-all bg-[var(--app-btn-primary-bg)] px-5 text-[13px] font-semibold !text-[var(--app-btn-primary-fg)] shadow-none disabled:cursor-not-allowed disabled:opacity-55 sm:w-auto"
                                    >
                                      <Zap className="h-4 w-4 shrink-0" />
                                      {expSendingNotification ? "Disparando..." : "Disparar"}
                                    </button>
                                  </div>
                                ) : null}
                                {expHasAttendanceStatus ? (
                                  <div className="hidden sm:flex shrink-0">
                                    <button
                                      type="button"
                                      onClick={() => void handleSendExperimentalPostAttendanceMessage(sl)}
                                      disabled={Boolean(expSendingPostAttendanceId) || Boolean((sl as any)?.experimental_class_post_attendance_message_sent_at || (sl as any)?.experimental_class_booking?.post_attendance_message_sent_at) || !expHasPhone}
                                      title={(() => {
                                        const alreadySent = Boolean(
                                          (sl as any)?.experimental_class_post_attendance_message_sent_at ||
                                            (sl as any)?.experimental_class_booking?.post_attendance_message_sent_at,
                                        );
                                        if (expSendingPostAttendanceId) {
                                          return "Enviando a mensagem de matrícula para este registro.";
                                        }
                                        if (alreadySent) {
                                          return "A mensagem de matrícula já foi enviada para este registro.";
                                        }
                                        if (!expHasPhone) {
                                          return "Registro não possui telefone cadastrado para receber a mensagem de matrícula.";
                                        }
                                        return "Enviar a mensagem de matrícula para o aluno após a aula experimental.";
                                      })()}
                                      className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-emerald-500/30 bg-emerald-500/10 text-emerald-800 hover:bg-emerald-500/15 disabled:cursor-not-allowed disabled:opacity-55"
                                    >
                                      {expSendingPostAttendanceId ? (
                                        <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                                      ) : (
                                        <Check className="h-4 w-4 shrink-0 text-emerald-700" />
                                      )}
                                    </button>
                                  </div>
                                ) : null}
                                <div className="flex w-full sm:w-auto shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (expIsGroupAssigned) {
                                        void handleOpenExperimentalGroupModal(sl);
                                        return;
                                      }
                                      handleOpenExperimentalBooking(sl);
                                    }}
                                      title={expIsGroupAssigned ? "Gerenciar turma desta aula experimental em grupo." : "Reagendar esta aula experimental."}
                                    className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-4 text-[13px] font-semibold text-[var(--app-text-85)] hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-55 sm:w-auto"
                                  >
                                    <Plus className="h-4 w-4" />
                                    {expIsGroupAssigned ? "Gerenciar turma" : "Reagendar"}
                                  </button>
                                </div>
                                {!expIsGroupAssigned ? (
                                <div className="relative w-full sm:w-auto shrink-0 sm:shrink sm:max-w-[320px]">
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (experimentalLockedProf) {
                                      if (expHasAttendanceStatus) {
                                        modalToast.warning("Professor não pode ser alterado após comparecimento marcado.");
                                      } else if (expBookingIsCancelled) {
                                        modalToast.warning("Professor não pode ser alterado após a aula experimental ser cancelada.");
                                      } else {
                                        modalToast.warning("Professor não pode ser alterado após o disparo ser realizado.");
                                      }
                                      return;
                                    }
                                    setExpAssignProfDropdownOpen((v) => !v);
                                  }}
                                  onBlur={() => {
                                    setTimeout(() => setExpAssignProfDropdownOpen(false), 180);
                                  }}
                                  disabled={expAssigningProfessor || experimentalLockedProf}
                                  className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 text-[13px] font-semibold text-[var(--app-text-85)] transition hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-55 sm:w-auto"
                                  title={(() => {
                                    if (experimentalLockedProf) {
                                      if (expHasAttendanceStatus) {
                                        return "Professor não pode ser alterado após comparecimento marcado.";
                                      } else if (expBookingIsCancelled) {
                                        return "Professor não pode ser alterado após a aula experimental ser cancelada.";
                                      }
                                      return "Professor não pode ser alterado após o disparo ser realizado.";
                                    }
                                    return expAssigned
                                      ? `Professor vinculado: ${expAssigned.name}`
                                      : "Selecionar professor responsável pela aula experimental";
                                  })()}
                                >
                                  {expAssigningProfessor ? (
                                    <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                                  ) : (
                                    <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--app-text-65)]" />
                                  )}
                                  <span className="truncate">
                                    {expAssigned
                                      ? `${expAssigned.name}`
                                      : "Selecionar professor"}
                                  </span>
                                  <ChevronDown className="h-4 w-4 shrink-0 text-[var(--app-text-65)]" />
                                </button>
                                {expAssignProfDropdownOpen ? (
                                  <div className="absolute right-0 top-full z-[380] mt-2 flex w-[300px] flex-col gap-1 overflow-hidden rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] p-1.5 shadow-lg">
                                    {EXPERIMENTAL_PROFESSOR_OPTIONS_CLIENT.map((opt) => {
                                      const isActive = expAssigned?.phone === opt.phone && expAssigned?.name === opt.name;
                                      const optionDisabled = expAssigningProfessor || experimentalLockedProf;
                                      return (
                                        <button
                                          key={opt.phone}
                                          type="button"
                                          disabled={optionDisabled}
                                          onClick={() => {
                                            if (experimentalLockedProf) {
                                              if (expHasAttendanceStatus) {
                                                modalToast.warning("Professor não pode ser alterado após comparecimento marcado.");
                                              } else if (expBookingIsCancelled) {
                                                modalToast.warning("Professor não pode ser alterado após a aula experimental ser cancelada.");
                                              } else {
                                                modalToast.warning("Professor não pode ser alterado após o disparo ser realizado.");
                                              }
                                              setExpAssignProfDropdownOpen(false);
                                              return;
                                            }
                                            setExpAssignProfDropdownOpen(false);
                                            void handleAssignProfessorExperimental(sl, { name: opt.name, phone: opt.phone });
                                          }}
                                          className={[
                                            "flex w-full items-center justify-between gap-3 rounded-xl px-3.5 py-3 text-left transition",
                                            isActive
                                              ? "border border-emerald-500/30 bg-emerald-500/10"
                                              : "border border-transparent hover:bg-[var(--app-hover)]",
                                            "disabled:cursor-not-allowed disabled:opacity-55",
                                          ].join(" ")}
                                          title={
                                            experimentalLockedProf
                                              ? expHasAttendanceStatus
                                                ? "Professor não pode ser alterado após comparecimento marcado."
                                                : expBookingIsCancelled
                                                  ? "Professor não pode ser alterado após a aula experimental ser cancelada."
                                                  : "Professor não pode ser alterado após o disparo ser realizado."
                                              : ""
                                          }
                                        >
                                          <div className="min-w-0 flex-1">
                                            <div className="truncate text-[13px] font-semibold text-[var(--app-text-85)]">
                                              {opt.name}
                                            </div>
                                          </div>
                                          {isActive ? (
                                            <div className="inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.12em] text-emerald-700">
                                              <Check className="h-3 w-3 shrink-0" />
                                              Atual
                                            </div>
                                          ) : null}
                                        </button>
                                      );
                                    })}
                                  </div>
                                ) : null}
                              </div>
                                ) : null}
                                {!expIsGroupAssigned ? (
                                <button
                                  type="button"
                                  onClick={() => void handleCancelExperimentalBooking(sl)}
                                  disabled={(() => {
                                    if (expCancellingBookingId === String(bk?.id ?? "").trim()) return true;
                                    if (expBookingIsCancelled) return true;
                                    if (expHasAttendanceStatus) return true;
                                    if (experimentalLockedProf) return true;
                                    if (!expAssigned) return true;
                                    return false;
                                  })()}
                                  title={(() => {
                                    if (expBookingIsCancelled) {
                                      return "Agendamento já foi cancelado.";
                                    }
                                    if (expHasAttendanceStatus) {
                                      return "Agendamento não pode ser cancelado após comparecimento marcado.";
                                    }
                                    if (experimentalLockedProf) {
                                      return "Agendamento não pode ser cancelado após o disparo ser realizado.";
                                    }
                                    if (!expAssigned) {
                                      return "Selecione o professor responsável antes de cancelar o agendamento.";
                                    }
                                    if (expCancellingBookingId === String(bk?.id ?? "").trim()) {
                                      return "Cancelando agendamento...";
                                    }
                                    return "Cancelar este agendamento de aula experimental.";
                                  })()}
                                  className="hidden sm:inline-flex h-10 w-10 shrink-0 items-center justify-center gap-2 rounded-xl border border-red-500/30 bg-red-500/10 text-red-700 transition hover:bg-red-500/15 disabled:cursor-not-allowed disabled:opacity-55"
                                >
                                  {expCancellingBookingId === String(bk?.id ?? "").trim() ? (
                                    <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                                  ) : (
                                    <X className="h-4 w-4 shrink-0" />
                                  )}
                                </button>
                                ) : null}
                              </div>
                              <div className="flex sm:hidden absolute top-5 right-5 z-10 items-center gap-2">
                                {expHasAttendanceStatus ? (
                                  <button
                                    type="button"
                                    onClick={() => void handleSendExperimentalPostAttendanceMessage(sl)}
                                    disabled={Boolean(expSendingPostAttendanceId) || Boolean((sl as any)?.experimental_class_post_attendance_message_sent_at || (sl as any)?.experimental_class_booking?.post_attendance_message_sent_at) || !expHasPhone}
                                    title={(() => {
                                      const alreadySent = Boolean(
                                        (sl as any)?.experimental_class_post_attendance_message_sent_at ||
                                          (sl as any)?.experimental_class_booking?.post_attendance_message_sent_at,
                                      );
                                      if (expSendingPostAttendanceId) {
                                        return "Enviando a mensagem de matrícula para este registro.";
                                      }
                                      if (alreadySent) {
                                        return "A mensagem de matrícula já foi enviada para este registro.";
                                      }
                                      if (!expHasPhone) {
                                        return "Registro não possui telefone cadastrado para receber a mensagem de matrícula.";
                                      }
                                      return "Enviar a mensagem de matrícula para o aluno após a aula experimental.";
                                    })()}
                                    className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-emerald-500/30 bg-emerald-500/10 text-emerald-800 hover:bg-emerald-500/15 disabled:cursor-not-allowed disabled:opacity-55"
                                  >
                                    {expSendingPostAttendanceId ? (
                                      <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                                    ) : (
                                      <Check className="h-4 w-4 shrink-0 text-emerald-700" />
                                    )}
                                  </button>
                                ) : null}
                                {!expIsGroupAssigned ? (
                                <button
                                  type="button"
                                  onClick={() => void handleCancelExperimentalBooking(sl)}
                                  disabled={(() => {
                                    if (expCancellingBookingId === String(bk?.id ?? "").trim()) return true;
                                    if (expBookingIsCancelled) return true;
                                    if (expHasAttendanceStatus) return true;
                                    if (experimentalLockedProf) return true;
                                    if (!expAssigned) return true;
                                    return false;
                                  })()}
                                  title={(() => {
                                    if (expBookingIsCancelled) {
                                      return "Agendamento já foi cancelado.";
                                    }
                                    if (expHasAttendanceStatus) {
                                      return "Agendamento não pode ser cancelado após comparecimento marcado.";
                                    }
                                    if (experimentalLockedProf) {
                                      return "Agendamento não pode ser cancelado após o disparo ser realizado.";
                                    }
                                    if (!expAssigned) {
                                      return "Selecione o professor responsável antes de cancelar o agendamento.";
                                    }
                                    if (expCancellingBookingId === String(bk?.id ?? "").trim()) {
                                      return "Cancelando agendamento...";
                                    }
                                    return "Cancelar este agendamento de aula experimental.";
                                  })()}
                                  className="inline-flex h-10 w-10 shrink-0 items-center justify-center gap-2 rounded-xl border border-red-500/30 bg-red-500/10 text-red-700 transition hover:bg-red-500/15 disabled:cursor-not-allowed disabled:opacity-55"
                                >
                                  {expCancellingBookingId === String(bk?.id ?? "").trim() ? (
                                    <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                                  ) : (
                                    <X className="h-4 w-4 shrink-0" />
                                  )}
                                </button>
                                ) : null}
                              </div>
                            </div>
                            {!expIsGroupAssigned && !expAssigned ? (
                              <div className="mt-3 flex sm:hidden min-w-0 items-center gap-2">
                                <div className="inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.12em] text-amber-700">
                                  <AlertTriangle className="h-3 w-3 shrink-0" />
                                  Escolha o professor
                                </div>
                              </div>
                            ) : null}
                            {expBookingIsCancelled ? (
                              <div className="mt-4 rounded-xl border border-red-500/35 bg-red-500/10 px-4 py-3">
                                <div className="text-[13px] font-semibold text-red-800">
                                  {(() => {
                                    const label = String(buildExperimentalMetaForList(sl).label ?? "").trim();
                                    if (!label) return "Aula cancelada";
                                    if (label.toLowerCase().startsWith("aula em:")) {
                                      return "Aula cancelada em:" + label.slice("aula em:".length);
                                    }
                                    return label.replace(/^Aula em:\s*/i, "Aula cancelada em: ");
                                  })()}
                                </div>
                                <div className="mt-1 text-[12px] text-red-700/80">
                                  Horário cancelado.
                                </div>
                              </div>
                            ) : (
                              <div className="mt-4 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 py-3">
                                <div className="text-[13px] font-semibold text-[var(--app-text-85)]">
                                  {buildExperimentalMetaForList(sl).label}
                                </div>
                                <div className="mt-1 text-[12px] text-[var(--app-text-60)]">
                                  Horário definido para esse registro.
                                </div>
                              </div>
                            )}

                            {!expUsesGroupFlow ? (
                            <div className="mt-5">
                              <div className="flex flex-col items-stretch gap-3 min-[600px]:flex-row min-[600px]:items-end">
                                <div className="min-w-0 flex-1">
                                  <label className="mb-1.5 block text-[12px] font-semibold text-[var(--app-text-70)]">
                                    Link da aula
                                  </label>
                                  <input
                                    type="url"
                                    inputMode="url"
                                    placeholder="https://meet.google.com/..."
                                    value={experimentalLessonLinkDraft}
                                    onChange={(e) =>
                                      setExpLessonLinkDraftByLeadId((prev) => ({
                                        ...prev,
                                        [sl.id]: e.target.value,
                                      }))
                                    }
                                    className="w-full min-w-0 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 py-3 text-[13px] font-semibold text-[var(--app-text-85)] placeholder:text-[var(--app-text-45)] transition focus:border-[var(--app-border-strong)] focus:outline-none disabled:cursor-not-allowed disabled:opacity-55"
                                    disabled={expSavingLessonLink || experimentalLockedProf}
                                  />
                                </div>
                                <button
                                  type="button"
                                  onClick={() => void handleSaveLessonLinkExperimental(sl)}
                                  disabled={expLessonLinkSaveDisabled}
                                  className="inline-flex h-[46px] w-full items-center justify-center gap-2 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 text-[13px] font-semibold text-[var(--app-text-85)] transition hover:bg-[var(--app-hover)] min-[600px]:w-auto disabled:cursor-not-allowed disabled:opacity-55"
                                >
                                  {expSavingLessonLink ? (
                                    <>
                                      <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                                      Salvando...
                                    </>
                                  ) : (
                                    <>
                                      <Save className="h-4 w-4 shrink-0" />
                                      {expSavedLink ? "Atualizar" : "Salvar"}
                                    </>
                                  )}
                                </button>
                              </div>
                            </div>
                            ) : null}
                          </div>
                        );
                      }
                      return (() => {
                        const groupCardState = deriveExperimentalGroupCardState({
                          lead: sl,
                          settingsEnabled: Boolean(experimentalGroupSettings?.enabled),
                        });
                        return (
                          <div className="overflow-hidden rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] p-5 shadow-none">
                            <div className="flex items-center gap-2">
                              <CalendarIcon className="h-5 w-5 text-[var(--app-text-70)]" />
                              <div className="text-[15px] font-bold text-[var(--app-text-85)]">
                                {isLeadAssignedToExperimentalGroup(sl) ? "Aula experimental em grupo" : "Aula experimental"}
                              </div>
                            </div>
                            <div className="mt-4 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 py-3 text-center">
                              <div className="text-[13px] font-semibold text-[var(--app-text-60)]">
                                Esse registro não possuí agendamentos em aberto.
                              </div>
                            </div>
                            <div className="mt-4 flex justify-end">
                              <button
                                type="button"
                                onClick={() => void handleOpenExperimentalGroupModal(sl)}
                                disabled={groupCardState.disabled}
                                title={groupCardState.disabled ? groupCardState.reasons[0] ?? "Turma em grupo indisponível." : "Gerenciar turma em grupo deste registro."}
                                className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 text-[13px] font-semibold text-[var(--app-text-85)] transition hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-55"
                              >
                                <Users className="h-4 w-4" />
                                Gerenciar turma em grupo
                              </button>
                            </div>
                          </div>
                        );
                      })();
                    })()}
                  </div>
                ) : null}

                {/* ============== HISTÓRICO (Contrato) ============== */}
                {activeTab === "historico" ? (
                  <div className="w-full rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] p-5 shadow-none">
                    {(() => {
                      const csRaw = String((sl as any)?.contract_status ?? "").trim().toLowerCase();
                      const signedAtRaw = String((sl as any)?.contract_signed_at ?? "").trim();
                      const pdfUrlRaw = String((sl as any)?.contract_pdf_url ?? "").trim();
                      const hasContract =
                        Boolean(csRaw) || Boolean(signedAtRaw) || Boolean(pdfUrlRaw);
                      let statusBadge: {
                        label: string;
                        tone: "ok" | "warn" | "muted" | "info";
                      } | null = null;
                      if (csRaw === "assinado" || signedAtRaw || pdfUrlRaw) {
                        statusBadge = { label: "Assinado", tone: "ok" };
                      } else if (csRaw === "aguardando_aceite") {
                        statusBadge = { label: "Aguardando aceite", tone: "warn" };
                      } else if (csRaw === "coletando_dados") {
                        statusBadge = { label: "Preenchendo dados", tone: "info" };
                      } else if (hasContract) {
                        statusBadge = { label: "Em andamento", tone: "info" };
                      }
                      const signedAtNice = (() => {
                        if (!signedAtRaw) return "";
                        try {
                          const d = new Date(signedAtRaw);
                          if (!Number.isFinite(d.getTime())) return signedAtRaw;
                          return d.toLocaleString("pt-BR", {
                            day: "2-digit",
                            month: "2-digit",
                            year: "numeric",
                            hour: "2-digit",
                            minute: "2-digit",
                          });
                        } catch {
                          return signedAtRaw;
                        }
                      })();
                      const wrapperCls = (tone: NonNullable<typeof statusBadge>["tone"]) => {
                        switch (tone) {
                          case "ok":
                            return "border-emerald-500/30 bg-emerald-500/10 text-emerald-800";
                          case "warn":
                            return "border-amber-500/30 bg-amber-500/10 text-amber-800";
                          case "info":
                            return "border-[#2563eb]/35 bg-[rgba(37,99,235,0.10)] text-[#1e3a8a]";
                          default:
                            return "border-[var(--app-border)] bg-[var(--app-solid-surface-2)] text-[var(--app-text-70)]";
                        }
                      };
                      const hasRealContractContent =
                        signedAtRaw || pdfUrlRaw || csRaw === "assinado";
                      if (!hasRealContractContent) {
                        return (
                          <div className="w-full">
                            <div className="flex items-center gap-2">
                              <FileText className="h-5 w-5 text-[var(--app-text-70)]" strokeWidth={2.25} />
                              <div className="text-[15px] font-bold text-[var(--app-text-85)]">
                                Contrato de matrícula
                              </div>
                            </div>
                            <div className="mt-4 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 py-3 text-center">
                              <div className="text-[13px] font-semibold text-[var(--app-text-60)]">
                                O contrato ainda não está disponível para esse registro.
                              </div>
                            </div>
                          </div>
                        );
                      }
                      return (
                        <div className="w-full">
                          <div className="flex flex-col items-stretch gap-4 sm:flex-row sm:items-start sm:justify-between">
                            <div className="flex items-start gap-3">
                              <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] text-[var(--app-text-70)]">
                                <FileText className="h-5 w-5" strokeWidth={2.25} />
                              </div>
                              <div className="min-w-0">
                                <div className="text-[15px] font-bold text-[var(--app-text-85)]">
                                  Contrato de matrícula
                                </div>
                                <div className="mt-0.5 text-[12px] text-[var(--app-text-60)]">
                                  Documento do aluno referente ao processo de matrícula recorrente.
                                </div>
                              </div>
                            </div>
                            {pdfUrlRaw ? (
                              <a
                                href={pdfUrlRaw}
                                target="_blank"
                                rel="noreferrer noopener"
                                className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-5 text-[13px] font-semibold text-[var(--app-text-85)] transition hover:bg-[var(--app-hover)] sm:w-auto"
                              >
                                <ExternalLink className="h-4 w-4 shrink-0" />
                                Baixar PDF
                              </a>
                            ) : null}
                          </div>

                          <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <div className="rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 py-3">
                              <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--app-text-60)]">
                                Status
                              </div>
                              <div className="mt-1 text-[14px] font-semibold text-[var(--app-text-85)]">
                                {statusBadge ? statusBadge.label : "Não iniciado"}
                              </div>
                            </div>
                            <div className="rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 py-3">
                              <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--app-text-60)]">
                                Assinado em
                              </div>
                              <div className="mt-1 text-[14px] font-semibold text-[var(--app-text-85)]">
                                {signedAtNice || "—"}
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                ) : null}

                {/* ============== OBSERVAÇÕES ============== */}
                {activeTab === "observacoes" ? (
                  <div className="w-full">
                    <div className="overflow-hidden rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] p-5 shadow-none">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-2">
                          <Pencil className="h-5 w-5 text-[var(--app-text-70)]" />
                          <div className="text-[15px] font-bold text-[var(--app-text-85)]">
                            Observações internas
                          </div>
                        </div>
                      </div>
                      <textarea
                        value={observacoesDraft}
                        onChange={(e) => setObservacoesDraft(e.target.value)}
                        rows={10}
                        placeholder="Adicione anotações sobre esse registro (só visíveis para o atendimento)..."
                        className="mt-4 min-h-[160px] w-full rounded-xl border border-[var(--app-border)] !bg-[var(--app-solid-surface-2)] px-4 py-3 text-[14px] font-medium leading-relaxed text-[var(--app-text-85)] placeholder:text-[var(--app-text-45)] focus:border-[var(--app-accent-color)]/35 focus:ring-0 outline-none resize-none"
                      />
                      <div className="mt-4 flex justify-end">
                        <button
                          type="button"
                          onClick={() => void handleSaveObservacoes()}
                          disabled={observacoesSaving || observacoesDraft === String((sl as any).internal_notes ?? "").trim()}
                          className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-5 text-[13px] font-semibold text-[var(--app-text-85)] hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {observacoesSaving ? <RefreshCw className="h-4 w-4 animate-spin" /> : null}
                          Salvar observações
                        </button>
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          );
        })()}
      </AppModal>

      {/* Modal Criar Lead (placeholder para próxima etapa) */}
      {renderCreateLeadModal()}

      {/* Modal Legenda Cores dos avatares (clicou no ícone Info ao lado do bot do bot) */}
      {renderColorLegendModal()}

      {/* Modal Editar Lead (clicou no botão Editar no header) */}
      {renderEditLeadModal()}

      {/* Modal Editar LOCALIZAÇÃO (clicou no botão Editar DENTRO do card Informações — SÓ Cidade + Estado) */}
      {renderEditLocationModal()}

      {/* MODAL MÉTRICAS: Resumo dos registros (clicou no ícone BarChart3 no header) */}
      {renderMetricsModal()}

      {/* MODAL FILTROS AVANCADOS: Clicou no ícone SlidersHorizontal (ao lado ESQUERDO do Bot!) */}
      {renderFiltersModal()}

      <AppModal
        open={experimentalGroupCreateTypeModalOpen}
        onClose={() => {
          if (experimentalGroupSettingsSaving || experimentalGroupSettingsLoading) return;
          setExperimentalGroupCreateTypeModalOpen(false);
          setExperimentalGroupCreatePairNumber(null);
        }}
        size="md"
        position="center"
        zIndexClass="z-[430]"
      >
        <div className="flex flex-col gap-4">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-[18px] font-bold text-[var(--app-text-85)]">Nova turma</h3>
              <div className="mt-1 text-[12px] text-[var(--app-text-55)]">
                Escolha se essa turma sera experimental ou recorrente.
              </div>
            </div>
            <button
              type="button"
              aria-label="Fechar"
              onClick={() => {
                if (experimentalGroupSettingsSaving || experimentalGroupSettingsLoading) return;
                setExperimentalGroupCreateTypeModalOpen(false);
                setExperimentalGroupCreatePairNumber(null);
              }}
              disabled={experimentalGroupSettingsSaving || experimentalGroupSettingsLoading}
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] text-[var(--app-text-70)] hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-60"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3">
            <button
              type="button"
              onClick={() => void handleCreateExperimentalGroupPair("experimental")}
              disabled={experimentalGroupSettingsSaving || experimentalGroupSettingsLoading}
              className="rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] p-4 text-left transition hover:border-[#ea580c]/35 hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-60"
            >
              <div className="text-[14px] font-bold text-[var(--app-text-85)]">
                Turma Experimental
              </div>
              <div className="mt-1 text-[12px] leading-relaxed text-[var(--app-text-60)]">
                A aula acontece uma unica vez, conforme o dia e horario agendados, sem repeticao.
              </div>
            </button>

            <button
              type="button"
              onClick={() => void handleCreateExperimentalGroupPair("recorrente")}
              disabled={experimentalGroupSettingsSaving || experimentalGroupSettingsLoading}
              className="rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] p-4 text-left transition hover:border-[#ea580c]/35 hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-60"
            >
              <div className="text-[14px] font-bold text-[var(--app-text-85)]">
                Turma Recorrente
              </div>
              <div className="mt-1 text-[12px] leading-relaxed text-[var(--app-text-60)]">
                A aula acontece semanalmente, sempre no mesmo dia da semana e horario definidos.
              </div>
            </button>
          </div>
        </div>
      </AppModal>

      <AppModal
        open={experimentalGroupSettingsOpen}
        onClose={() => {
          void handleRequestCloseExperimentalGroupSettings();
        }}
        size="md"
        position="center"
        zIndexClass="z-[420]"
      >
        <div className="flex w-full flex-col gap-0">
          <div className="flex shrink-0 items-center justify-between gap-3 pb-1">
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[rgba(234,88,12,0.15)]">
                <Users className="h-5 w-5 text-[#9a3412]" />
              </div>
              <div className="min-w-0">
                <h3 className="truncate text-[18px] font-bold leading-tight text-[var(--app-text-85)]">
                  Aulas em Grupo
                </h3>
                <div className="mt-0.5 text-[12px] text-[var(--app-text-55)]">
                  Dias e horarios usados no Atendimento.
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label="Abrir Turmas"
                onClick={() => {
                  handleOpenExperimentalGroupPairs();
                }}
                disabled={experimentalGroupSettingsSaving || experimentalGroupSettingsLoading}
                className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] text-[var(--app-text-70)] hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-60"
              >
                <Plus className="h-4 w-4" />
              </button>
              <button
                type="button"
                aria-label="Fechar"
                onClick={() => {
                  void handleRequestCloseExperimentalGroupSettings();
                }}
                className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] text-[var(--app-text-70)] hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-60"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="mt-5 space-y-4">
            {experimentalGroupFormPairs.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[var(--app-border)] bg-[var(--app-solid-surface)] px-4 py-6 text-center text-[14px] font-medium text-[var(--app-text-55)]">
                Nenhuma turma criada.
              </div>
            ) : null}
            {experimentalGroupFormPairs.map((pair) => (
              (() => {
                const recurringPairCategory =
                  String(pair.recurringSlot?.pairCategory ?? "").trim().toLowerCase() === "recorrente";
                const experimentalPairCategory =
                  String(pair.experimentalSlot?.pairCategory ?? "").trim().toLowerCase() === "recorrente";
                const isRecurringPair = recurringPairCategory || experimentalPairCategory;
                const recurringSlotConfigured = Boolean(
                  String(pair.recurringSlot?.professorName ?? "").trim() ||
                  String(pair.recurringSlot?.professorPhone ?? "").trim() ||
                  String(pair.recurringSlot?.weekday ?? "").trim() ||
                  String(pair.recurringSlot?.professor_time ?? "").trim() ||
                  String(pair.recurringSlot?.professorDate ?? "").trim(),
                );
                const card = isRecurringPair
                  ? (recurringSlotConfigured ? pair.recurringSlot : pair.experimentalSlot)
                  : pair.experimentalSlot;
                const index =
                  card.slotType === "recorrente" ? pair.recurringIndex : pair.experimentalIndex;
                const pairAvailability =
                  experimentalGroupAvailabilityByProfessor[String(card.professorPhone ?? "").trim()] ??
                  experimentalGroupAvailability;
                const dateOptions = pairAvailability?.dates ?? [];
                const latestExperimentalClass = pair.latestExperimentalClass;
                const selectedDateId = resolveExperimentalGroupSelectedDateIdForPair({
                  pairId: pair.pairId,
                  storedDateIdsByPairId: experimentalGroupFormDateIdsByPairId,
                  availability: pairAvailability,
                  slot: card,
                  hasExperimentalMembers: pair.hasExperimentalMembers,
                  assignedProfessorDate: latestExperimentalClass?.professor_date ?? "",
                  preferAssignedProfessorDate: !isRecurringPair,
                });
                const selectedDateSlotsBase = getExperimentalAvailabilitySlotsForDate(
                  pairAvailability,
                  selectedDateId,
                );
                const selectedDateSlots = (() => {
                  const assignedProfessorDate = String(
                    latestExperimentalClass?.professor_date ?? "",
                  ).trim();
                  const assignedProfessorTime = String(
                    latestExperimentalClass?.professor_time ?? "",
                  ).trim();
                  const assignedProfessorStartAt = String(
                    latestExperimentalClass?.professor_start_at ?? "",
                  ).trim();
                  if (
                    isRecurringPair ||
                    !pair.hasExperimentalMembers ||
                    !assignedProfessorDate ||
                    !assignedProfessorTime ||
                    selectedDateId !== assignedProfessorDate ||
                    selectedDateSlotsBase.some(
                      (timeOption) => timeOption.professorTime === assignedProfessorTime,
                    )
                  ) {
                    return selectedDateSlotsBase;
                  }
                  return [
                    ...selectedDateSlotsBase,
                    {
                      id: `assigned-${pair.pairId}-${String(latestExperimentalClass?.group_class_id ?? "").trim()}`,
                      professorDate: assignedProfessorDate,
                      professorTime: assignedProfessorTime,
                      professorStartAt: assignedProfessorStartAt,
                      leadDate: assignedProfessorDate,
                      leadTime: assignedProfessorTime,
                      displayLabel: assignedProfessorTime,
                    },
                  ].sort((left, right) =>
                    String(left.professorTime ?? "").localeCompare(String(right.professorTime ?? "")),
                  );
                })();
                const actionsMenuOpen = experimentalGroupActionMenuPairId === pair.pairId;
                const sendingMatriculaThisPair = experimentalGroupCompletingPairId === pair.pairId;
                const sendingNotificationThisPair =
                  experimentalGroupSendingNotificationPairId === pair.pairId;
                const experimentalGroupNotificationSentAt = String(
                  latestExperimentalClass?.student_notification_sent_at ?? "",
                ).trim();
                const togglingThisPair = experimentalGroupTogglingPairId === pair.pairId;
                const hasPendingLessonLinkChange = hasPendingExperimentalGroupLessonLinkChange(
                  pair.pairId,
                );
                const hasPendingSaveForThisCard =
                  hasPendingLessonLinkChange || experimentalGroupSettingsHasPendingChanges;
                const hasPendingPairNameChange = hasPendingExperimentalGroupPairNameChange(
                  pair.pairId,
                );
                const displayPairName =
                  String(card.pairName ?? "").trim() || `Turma ${pair.pairNumber}`;
                const pairCategoryLabel = isRecurringPair ? "Turma Recorrente" : "Turma Experimental";
                const recurringProfessorConfigured =
                  Boolean(String(card.professorName ?? "").trim()) ||
                  Boolean(String(card.professorPhone ?? "").trim());
                const recurringScheduleConfigured =
                  Boolean(String(card.weekday ?? "").trim()) &&
                  Boolean(String(card.professor_time ?? "").trim());
                const canSendExperimentalGroupMatricula =
                  !isRecurringPair &&
                  pair.members.length > 0 &&
                  Boolean(latestExperimentalClass?.group_class_id) &&
                  Boolean(experimentalGroupNotificationSentAt);
                const savedExperimentalGroupLessonLink = String(
                  latestExperimentalClass?.lesson_link ?? "",
                ).trim();
                const canSendExperimentalGroupNotification =
                  !isRecurringPair &&
                  pair.members.length > 0 &&
                  Boolean(latestExperimentalClass?.group_class_id) &&
                  Boolean(savedExperimentalGroupLessonLink);
                const canSendRecurringGroupNotification =
                  isRecurringPair &&
                  pair.members.length > 0 &&
                  recurringProfessorConfigured &&
                  recurringScheduleConfigured;
                const inactiveCardContentClass = card.enabled ? "" : "opacity-60";
                return (
                  <div
                    key={`group-pair-${pair.pairId}`}
                    className={[
                      "rounded-2xl border p-4 transition",
                      card.enabled
                        ? "border-[var(--app-border)] bg-[var(--app-solid-surface)]"
                        : "border-[var(--app-border)] bg-[var(--app-solid-surface)]",
                    ].join(" ")}
                  >
                    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2">
                        <div className={["min-w-0", inactiveCardContentClass].join(" ")}>
                          <div className="pb-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--app-text-45)]">
                            {pairCategoryLabel}
                          </div>
                          <div className="text-[14px] font-bold text-[var(--app-text-85)]">
                            {displayPairName}
                          </div>
                        </div>
                        <div className="relative self-start justify-self-end">
                          <button
                            type="button"
                            aria-label={`Abrir ações da turma ${pair.pairNumber}`}
                            aria-expanded={actionsMenuOpen}
                            onClick={() =>
                              setExperimentalGroupActionMenuPairId((value) =>
                                value === pair.pairId ? "" : pair.pairId,
                              )
                            }
                            onBlur={() => {
                              setTimeout(() => setExperimentalGroupActionMenuPairId(""), 180);
                            }}
                            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] text-[var(--app-text-70)] transition hover:bg-[var(--app-hover)]"
                          >
                            <ChevronDown
                              className={[
                                "h-4 w-4 shrink-0 transition-transform",
                                actionsMenuOpen ? "rotate-180" : "",
                              ].join(" ")}
                            />
                          </button>
                          {actionsMenuOpen ? (
                            <div className="absolute right-0 top-full z-[390] mt-2 flex min-w-[210px] flex-col gap-1 overflow-hidden rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] p-1.5 shadow-lg">
                              <button
                                type="button"
                                onClick={() => void handleToggleExperimentalGroupPairEnabled(pair.pairId)}
                                disabled={
                                  experimentalGroupSettingsSaving ||
                                  experimentalGroupSettingsLoading ||
                                  Boolean(experimentalGroupTogglingPairId)
                                }
                                className="inline-flex min-h-[38px] items-center justify-between gap-3 rounded-xl px-3 text-left text-[13px] font-semibold text-[var(--app-text-80)] transition hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-55"
                              >
                                <span>{card.enabled ? "Desativar turma" : "Ativar turma"}</span>
                                {togglingThisPair ? (
                                  <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                                ) : (
                                  <span className="text-[11px] font-medium text-[var(--app-text-50)]">
                                    {card.enabled ? "Ativa" : "Inativa"}
                                  </span>
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleCompleteExperimentalGroupPair(pair.pairId)}
                                disabled={!canSendExperimentalGroupMatricula || sendingMatriculaThisPair}
                                title={
                                  canSendExperimentalGroupMatricula
                                    ? "Enviar mensagem de matrícula para a turma"
                                    : "Disponível somente após a notificação agendada da aula experimental em grupo ou após Disparar agora"
                                }
                                className="inline-flex min-h-[38px] items-center justify-between gap-3 rounded-xl px-3 text-left text-[13px] font-semibold text-[var(--app-text-80)] transition hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-55"
                              >
                                <span>Check (✓)</span>
                                {sendingMatriculaThisPair ? (
                                  <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                                ) : null}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  isRecurringPair
                                    ? void handleSendRecurringGroupNotificationPair(pair.pairId)
                                    : latestExperimentalClass?.group_class_id
                                      ? void handleSendStudentNotificationExperimentalGroup(
                                          pair.pairId,
                                          latestExperimentalClass.group_class_id,
                                        )
                                      : undefined
                                }
                                disabled={
                                  !(
                                    isRecurringPair
                                      ? canSendRecurringGroupNotification
                                      : canSendExperimentalGroupNotification
                                  ) || sendingNotificationThisPair
                                }
                                title={
                                  isRecurringPair
                                    ? canSendRecurringGroupNotification
                                      ? "Enviar agora as notificações da turma recorrente"
                                      : "Disponível assim que professor, dia e horário da turma recorrente estiverem configurados"
                                    : canSendExperimentalGroupNotification
                                      ? "Enviar agora a notificação da aula experimental em grupo"
                                      : "Disponível somente após salvar o link da aula na turma"
                                }
                                className="inline-flex min-h-[38px] items-center justify-between gap-3 rounded-xl px-3 text-left text-[13px] font-semibold text-[var(--app-text-80)] transition hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-55"
                              >
                                <span>Disparar agora</span>
                                {sendingNotificationThisPair ? (
                                  <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                                ) : null}
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleRemoveExperimentalGroupPair(pair.pairId)}
                                title={
                                  pair.hasAssignedMembers
                                    ? `Turma com ${pair.assignedCount} registro(s) atribuido(s)`
                                    : `Excluir turma ${pair.pairNumber}`
                                }
                                className={[
                                  "inline-flex min-h-[38px] items-center justify-between gap-3 rounded-xl px-3 text-left text-[13px] font-semibold transition hover:bg-[rgba(239,68,68,0.08)]",
                                  pair.hasAssignedMembers
                                    ? "text-[#b91c1c]"
                                    : "text-[var(--app-text-80)]",
                                ].join(" ")}
                              >
                                <span>Excluir turma</span>
                              </button>
                            </div>
                          ) : null}
                        </div>
                      </div>
                    <div className={["mt-4 space-y-4", inactiveCardContentClass].join(" ")}>
                      <div className="space-y-2">
                        <div className="flex items-center gap-3">
                          <label className="text-xs font-semibold text-[var(--app-text-70)]">
                            Nome da turma
                          </label>
                        </div>
                        <input
                          type="text"
                          value={String(card.pairName ?? "")}
                          onChange={(e) =>
                            updateExperimentalGroupFormSlot(
                              index,
                              { pairName: e.target.value },
                              { syncPair: true },
                            )
                          }
                          placeholder={`Turma ${pair.pairNumber}`}
                          maxLength={80}
                          className="w-full min-w-0 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 py-3 text-[13px] font-semibold text-[var(--app-text-85)] placeholder:text-[var(--app-text-45)] transition focus:border-[var(--app-border-strong)] focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                          disabled={experimentalGroupSettingsSaving || experimentalGroupSettingsLoading}
                        />
                      </div>

                      <div className="space-y-2">
                        <div className="flex items-center gap-3">
                          <label className="text-xs font-semibold text-[var(--app-text-70)]">
                            Professor da turma
                          </label>
                        </div>
                        <div className="relative">
                          <button
                            type="button"
                            onClick={() =>
                              setExperimentalGroupSettingsAssignProfPairId((value) =>
                                value === pair.pairId ? "" : pair.pairId,
                              )
                            }
                            onBlur={() => {
                              setTimeout(() => setExperimentalGroupSettingsAssignProfPairId(""), 180);
                            }}
                            className="inline-flex min-h-[44px] w-full items-center justify-between gap-3 rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-4 text-left text-[13px] font-semibold text-[var(--app-text-85)] transition hover:bg-[var(--app-hover)]"
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--app-text-65)]" />
                              <span className="min-w-0 truncate">
                                {card.professorName || "Selecionar professor"}
                              </span>
                            </span>
                            <ChevronDown className="h-4 w-4 shrink-0 text-[var(--app-text-65)]" />
                          </button>
                          {experimentalGroupSettingsAssignProfPairId === pair.pairId ? (
                            <div className="absolute left-0 top-full z-[380] mt-2 flex w-full flex-col gap-1 overflow-hidden rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] p-1.5 shadow-lg">
                              {EXPERIMENTAL_PROFESSOR_OPTIONS_CLIENT.map((opt) => {
                                const isActive =
                                  card.professorPhone === opt.phone && card.professorName === opt.name;
                                return (
                                  <button
                                    key={`group-settings-prof-${pair.pairId}-${opt.phone}`}
                                    type="button"
                                    onClick={() => {
                                      setExperimentalGroupSettingsAssignProfPairId("");
                                      updateExperimentalGroupFormSlot(
                                        index,
                                        {
                                          professorName: opt.name,
                                          professorPhone: opt.phone,
                                          weekday: "",
                                          professorDate: "",
                                          professor_time: "",
                                        },
                                        { syncPair: true },
                                      );
                                      setExperimentalGroupFormDateIdsByPairId((prev) => {
                                        const next = { ...prev };
                                        delete next[pair.pairId];
                                        return next;
                                      });
                                    }}
                                    className={[
                                      "flex w-full items-center justify-between gap-3 rounded-xl px-3.5 py-3 text-left transition",
                                      isActive
                                        ? "border border-emerald-500/30 bg-emerald-500/10"
                                        : "border border-transparent hover:bg-[var(--app-hover)]",
                                    ].join(" ")}
                                  >
                                    <div className="min-w-0 flex-1">
                                      <div className="truncate text-[13px] font-semibold text-[var(--app-text-85)]">
                                        {opt.name}
                                      </div>
                                    </div>
                                    {isActive ? (
                                      <div className="inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.12em] text-emerald-700">
                                        <Check className="h-3 w-3 shrink-0" />
                                        Atual
                                      </div>
                                    ) : null}
                                  </button>
                                );
                              })}
                            </div>
                          ) : null}
                        </div>
                      </div>

                      <div className="space-y-2">
                        <div className="flex items-center gap-3">
                          <label className="text-xs font-semibold text-[var(--app-text-70)]">
                            Dias disponíveis
                          </label>
                        </div>
                        {!card.professorPhone ? (
                          <div className="rounded-2xl border border-dashed border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 py-5 text-center text-[12px] font-medium text-[var(--app-text-55)]">
                            Selecione o professor primeiro.
                          </div>
                        ) : !dateOptions.length ? (
                          <div className="rounded-2xl border border-dashed border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 py-5 text-center text-[12px] font-medium text-[var(--app-text-55)]">
                            Nao ha dias disponiveis no momento.
                          </div>
                        ) : (
                          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                            {dateOptions.map((dateOption) => {
                              const dateSlots = getExperimentalAvailabilitySlotsForDate(
                                pairAvailability,
                                dateOption.id,
                              );
                              const weekdayKey = getExperimentalAvailabilityWeekdayForDate(
                                pairAvailability,
                                dateOption.id,
                              );
                              const shortLabel =
                                EXPERIMENTAL_GROUP_WEEKDAY_SHORT_LABELS[weekdayKey] ?? weekdayKey;
                              const isSelected = selectedDateId === dateOption.id;
                              return (
                                <button
                                  key={`group-slot-${index}-${dateOption.id}`}
                                  type="button"
                                  disabled={!card.enabled || !card.professorPhone}
                                  onClick={() =>
                                    updateExperimentalGroupFormDateSelection(index, dateOption.id)
                                  }
                                  className={[
                                    "flex min-h-[76px] flex-col items-center justify-center gap-1 rounded-2xl border px-2 py-2 text-center transition duration-150 disabled:cursor-not-allowed disabled:opacity-60",
                                    isSelected
                                      ? "!border-transparent !bg-[#ea580c] !text-white shadow-md"
                                      : "border-[var(--app-border)] bg-[var(--app-solid-surface)] text-[var(--app-text-85)] hover:border-[#ea580c]/35 hover:bg-[var(--app-hover)] hover:text-[var(--app-text-90)]",
                                  ].join(" ")}
                                >
                                  <div
                                    className={
                                      isSelected
                                        ? "text-[11px] font-semibold uppercase tracking-wide !text-white/95"
                                        : "text-[11px] font-semibold uppercase tracking-wide text-[var(--app-text-50)]"
                                    }
                                  >
                                    {shortLabel}
                                  </div>
                                  <div
                                    className={
                                      isSelected
                                        ? "max-w-full truncate px-1 text-[18px] font-semibold leading-tight !text-white sm:text-[20px]"
                                        : "max-w-full truncate px-1 text-[18px] font-semibold leading-tight text-[var(--app-text-92)] sm:text-[20px]"
                                    }
                                  >
                                    {dateOption.dayLabel}
                                  </div>
                                  <div
                                    className={
                                      isSelected
                                        ? "text-[10px] font-semibold !text-white/90"
                                        : "text-[10px] font-semibold text-[var(--app-text-55)]"
                                    }
                                  >
                                    {dateSlots.length} {dateSlots.length === 1 ? "horário" : "horários"}
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      <div className="space-y-2">
                        <div className="flex items-center gap-3">
                          <label className="text-xs font-semibold text-[var(--app-text-70)]">
                            Horários disponíveis
                          </label>
                        </div>
                        {!card.professorPhone ? (
                          <div className="rounded-2xl border border-dashed border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 py-5 text-center text-[12px] font-medium text-[var(--app-text-55)]">
                            Selecione o professor primeiro.
                          </div>
                        ) : !selectedDateId ? (
                          <div className="rounded-2xl border border-dashed border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 py-5 text-center text-[12px] font-medium text-[var(--app-text-55)]">
                            Selecione o dia primeiro.
                          </div>
                        ) : !selectedDateSlots.length ? (
                          <div className="rounded-2xl border border-dashed border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 py-5 text-center text-[12px] font-medium text-[var(--app-text-55)]">
                            Nao ha horarios disponiveis neste dia.
                          </div>
                        ) : (
                          <div className="grid grid-cols-2 gap-2 min-[520px]:grid-cols-3 sm:grid-cols-4">
                            {selectedDateSlots.map((timeOption) => {
                              const isSelected = card.professor_time === timeOption.professorTime;
                              return (
                                <button
                                  key={`group-slot-${index}-${timeOption.id}`}
                                  type="button"
                                  disabled={!card.enabled || !card.professorPhone}
                                  onClick={() =>
                                    {
                                      setExperimentalGroupFormDateIdsByPairId((prev) => ({
                                        ...prev,
                                        [pair.pairId]: selectedDateId,
                                      }));
                                      updateExperimentalGroupFormSlot(
                                        index,
                                        {
                                          weekday:
                                            getExperimentalAvailabilityWeekdayForDate(
                                              pairAvailability,
                                              selectedDateId,
                                            ) || card.weekday,
                                          professorDate:
                                            timeOption.professorDate || selectedDateId,
                                          professor_time: timeOption.professorTime,
                                        },
                                        { syncPair: true },
                                      );
                                    }
                                  }
                                  className={[
                                    "flex h-11 items-center justify-center rounded-2xl border px-2 text-[14px] font-semibold transition duration-150 disabled:cursor-not-allowed disabled:opacity-60 sm:h-12 sm:text-[15px]",
                                    isSelected
                                      ? "!border-transparent !bg-[#ea580c] !text-white shadow-md"
                                      : "border-[var(--app-border)] bg-[var(--app-solid-surface)] text-[var(--app-text-85)] hover:border-[#ea580c]/35 hover:bg-[var(--app-hover)] hover:text-[var(--app-text-90)]",
                                  ].join(" ")}
                                >
                                  {timeOption.professorTime}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      <div className="space-y-2">
                        <div className="flex items-center gap-3">
                          <label className="text-xs font-semibold text-[var(--app-text-70)]">
                            Registros vinculados
                          </label>
                        </div>
                        {pair.members.length === 0 ? (
                          <div className="rounded-2xl border border-dashed border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 py-5 text-center text-[12px] font-medium text-[var(--app-text-55)]">
                            Nenhum registro vinculado.
                          </div>
                        ) : (
                          <div className="space-y-2">
                            {pair.members.map((member) => {
                              const memberName = String(member.full_name ?? "").trim() || "Sem nome";
                              const memberPhone = String(member.phone ?? "").trim();
                              return (
                                <div
                                  key={`group-pair-member-${pair.pairId}-${member.lead_id}`}
                                  className="rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-3 py-3"
                                >
                                  <div className="text-[13px] font-semibold text-[var(--app-text-85)]">
                                    {memberName}
                                  </div>
                                  <div className="mt-1 text-[12px] text-[var(--app-text-60)]">
                                    {memberPhone ? formatPhoneNumber(memberPhone) : "Telefone nao informado"}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      {pair.hasExperimentalMembers &&
                      latestExperimentalClass?.group_class_id &&
                      card.slotType === "experimental" ? (
                        <div className="space-y-2">
                          <label className="text-xs font-semibold text-[var(--app-text-70)]">
                            Link da aula
                          </label>
                          <div className="flex flex-col items-stretch gap-3 min-[600px]:flex-row min-[600px]:items-end">
                            <div className="min-w-0 flex-1">
                              <input
                                type="url"
                                inputMode="url"
                                placeholder="https://meet.google.com/..."
                                value={String(
                                  experimentalGroupLessonLinkDraftByPairId[pair.pairId] ?? "",
                                )}
                                onChange={(e) => {
                                  const nextValue = e.target.value;
                                  setExperimentalGroupLessonLinkDraftByPairId((prev) => ({
                                    ...prev,
                                    [pair.pairId]: nextValue,
                                  }));
                                }}
                                className="w-full min-w-0 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 py-3 text-[13px] font-semibold text-[var(--app-text-85)] placeholder:text-[var(--app-text-45)] transition focus:border-[var(--app-border-strong)] focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                                disabled={experimentalGroupLessonLinkSavingPairId === pair.pairId}
                              />
                            </div>
                          </div>
                        </div>
                      ) : null}

                      <div className="flex justify-end pt-1">
                        <button
                          type="button"
                          aria-label={`Salvar turma ${pair.pairNumber}`}
                          title={
                            hasPendingLessonLinkChange
                              ? "Salvar link da aula desta turma"
                              : hasPendingSaveForThisCard
                                ? "Salvar alterações das turmas"
                                : "Nenhuma alteração pendente"
                          }
                          onClick={() => {
                            void (async () => {
                              let handled = false;
                              if (
                                hasPendingLessonLinkChange &&
                                latestExperimentalClass?.group_class_id
                              ) {
                                handled = await handleSaveExperimentalGroupLessonLink(
                                  pair.pairId,
                                  latestExperimentalClass.group_class_id,
                                  { silent: false },
                                );
                              }
                              if (experimentalGroupSettingsHasPendingChanges) {
                                handled =
                                  (await handleSaveExperimentalGroupSettings({
                                    silent: false,
                                    successMessage: hasPendingPairNameChange
                                      ? "Turma renomeada."
                                      : undefined,
                                  })) ||
                                  handled;
                              }
                              if (!handled) {
                                modalToast.info("Nenhuma alteração pendente.");
                              }
                            })();
                          }}
                          disabled={
                            experimentalGroupSettingsSaving ||
                            experimentalGroupSettingsLoading ||
                            experimentalGroupLessonLinkSavingPairId === pair.pairId ||
                            !hasPendingSaveForThisCard
                          }
                          className="inline-flex h-9 items-center justify-center gap-2 rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-3 text-[12px] font-semibold text-[var(--app-text-70)] transition hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {experimentalGroupSettingsSaving ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : (
                            <Save className="h-4 w-4" />
                          )}
                          <span>Salvar</span>
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })()
            ))}

          </div>
        </div>
      </AppModal>

      <AppModal
        open={isExperimentalGroupModalOpen}
        onClose={() => setIsExperimentalGroupModalOpen(false)}
        size="lg"
        position="center"
        zIndexClass="z-[420]"
      >
        <div className="flex flex-col gap-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h3 className="text-[18px] font-bold text-[var(--app-text-85)]">
                Aula em Grupo
              </h3>
              <div className="mt-1 text-[12px] text-[var(--app-text-55)]">
                {experimentalGroupLeadSlotType === "recorrente"
                  ? "Registro recorrente"
                  : experimentalGroupLeadSlotType === "experimental"
                    ? "Registro experimental"
                    : "Registro selecionado"}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setIsExperimentalGroupModalOpen(false)}
              className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] text-[var(--app-text-70)] hover:bg-[var(--app-hover)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {experimentalGroupLoading ? (
            <div className="flex items-center justify-center gap-2 rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 py-8 text-[13px] text-[var(--app-text-60)]">
              <Loader2 className="h-4 w-4 animate-spin" />
              Carregando turmas disponíveis...
            </div>
          ) : (
            <>
              {(() => {
                return (
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                {experimentalGroupVisibleSlots.length === 0 ? (
                  <div className="rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 py-6 text-[13px] text-[var(--app-text-55)]">
                    Nenhuma turma disponível no momento.
                  </div>
                ) : (
                  <div className="space-y-4 lg:col-span-2">
                    <div className="space-y-2">
                      <div className="flex items-center gap-3">
                        <label className="text-xs font-semibold text-[var(--app-text-70)]">
                          Turmas disponíveis
                          <span className="ml-2 font-normal text-[var(--app-text-45)]">
                            ({experimentalGroupTurmaOptions.length})
                          </span>
                        </label>
                      </div>

                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {experimentalGroupTurmaOptions.map((turma) => {
                          const isSelected = experimentalGroupSelectedPairId === turma.pairId;
                          const previewDate = String(turma.previewDate ?? "").trim();
                          const previewTime = String(turma.previewTime ?? "").trim();
                          const scheduleSummary =
                            previewDate && previewTime
                              ? `Aula em: ${formatAtendimentoDate(previewDate)}, ${previewTime}h`
                              : previewDate
                                ? `Aula em: ${formatAtendimentoDate(previewDate)}`
                                : previewTime
                                  ? `Horário: ${previewTime}h`
                                  : "Dia e horário definidos na turma";
                          return (
                            <button
                              key={turma.pairId}
                              type="button"
                              onClick={() => {
                                setExperimentalGroupSelectedPairId(turma.pairId);
                                setExperimentalGroupSelectedDateId(null);
                                setExperimentalGroupSelectedSlotId(null);
                              }}
                              className={[
                                "rounded-2xl border px-4 py-4 text-left transition",
                                isSelected
                                  ? "border-[#ea580c]/35 bg-[rgba(234,88,12,0.08)] text-[var(--app-text-85)] shadow-sm"
                                  : "border-[var(--app-border)] bg-[var(--app-solid-surface)] text-[var(--app-text-85)] hover:border-[#ea580c]/35 hover:bg-[var(--app-hover)]",
                              ].join(" ")}
                            >
                              <div className="flex items-start justify-between gap-3">
                                <div className="min-w-0">
                                  <div
                                    className={
                                      "text-[14px] font-bold " +
                                      (isSelected ? "text-[var(--app-text-90)]" : "text-[var(--app-text-85)]")
                                    }
                                  >
                                    {String(turma.pairName ?? "").trim() || `Turma ${turma.turmaNumber}`} disponível
                                  </div>
                                  <div
                                    className={
                                      "mt-1 text-[12px] " +
                                      (isSelected ? "text-[var(--app-text-65)]" : "text-[var(--app-text-55)]")
                                    }
                                  >
                                    {turma.professorName || "Professor definido na turma"}
                                  </div>
                                  <div
                                    className={
                                      "mt-2 text-[12px] font-medium " +
                                      (isSelected ? "text-[var(--app-text-70)]" : "text-[var(--app-text-60)]")
                                    }
                                  >
                                    {scheduleSummary}
                                  </div>
                                </div>
                                {turma.hasCurrentLeadAssigned ? (
                                  <div
                                    className={[
                                      "inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.12em]",
                                      isSelected
                                        ? "border border-[#ea580c]/35 bg-[#ea580c] !text-white"
                                        : "border border-white/20 bg-white/15 !text-white",
                                    ].join(" ")}
                                  >
                                    Atual
                                  </div>
                                ) : null}
                              </div>
                              <div
                                className={
                                  "mt-3 text-[12px] " +
                                  (isSelected ? "text-[var(--app-text-65)]" : "text-[var(--app-text-55)]")
                                }
                              >
                                Alunos: {turma.occupiedSeats}/{turma.capacity} | Vagas:{" "}
                                {turma.availableSeats}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {experimentalGroupSelectedPairId ? (
                      null
                    ) : (
                      <div className="rounded-2xl border border-dashed border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 py-5 text-center text-[13px] text-[var(--app-text-55)]">
                        Selecione uma turma disponível primeiro.
                      </div>
                    )}
                  </div>
                )}
              </div>
                );
              })()}

              {selectedExperimentalGroupSlot ? (
                <div className="flex justify-end">
                  {(() => {
                    const isCurrentLeadAssigned = Boolean(
                      selectedExperimentalGroupSlot.is_current_lead_assigned,
                    );
                    const actionDisabled = isCurrentLeadAssigned
                      ? experimentalGroupActionLoading
                      : experimentalGroupActionLoading ||
                        selectedExperimentalGroupSlot.is_full ||
                        !experimentalGroupCanOpenModal;
                    const willOnlyAssignExperimental =
                      !isCurrentLeadAssigned &&
                      experimentalGroupLeadSlotType === "experimental" &&
                      selectedExperimentalGroupSlot.slot_type === "experimental" &&
                      !resolveExperimentalGroupLessonLinkForSlot(selectedExperimentalGroupSlot);
                    return (
                  <button
                    type="button"
                    disabled={actionDisabled}
                    onClick={() =>
                      isCurrentLeadAssigned
                        ? void handleRemoveLeadFromExperimentalGroup(
                            selectedExperimentalGroupSlot,
                            experimentalGroupLead?.id ?? "",
                          )
                        : void handleConfirmSelectedExperimentalGroup(selectedExperimentalGroupSlot)
                    }
                    className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl bg-[#ea580c] px-4 text-[13px] font-semibold !text-white disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {experimentalGroupActionLoading ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : isCurrentLeadAssigned ? (
                      <X className="h-4 w-4" />
                    ) : (
                      <Check className="h-4 w-4" />
                    )}
                    {isCurrentLeadAssigned
                      ? "Sair da turma"
                      : willOnlyAssignExperimental
                        ? "Entrar na turma"
                        : "Confirmar turma"}
                  </button>
                    );
                  })()}
                </div>
              ) : null}
            </>
          )}
        </div>
      </AppModal>

      {/* Modal Agendar / Reagendar aula experimental */}
      <AppModal
        open={isEditExperimentalOpen}
        onClose={handleCloseExperimentalBooking}
        size="md"
        position="center"
        zIndexClass="z-[400]"
        fullScreenOnMobile={false}
        closeOnBackdrop={savingExperimentalLeadId === null}
        closeOnEscape={savingExperimentalLeadId === null}
      >
        <div className="flex w-full flex-col gap-0">
          <div className="flex shrink-0 items-center justify-between gap-3 pb-1">
            <div className="flex items-center gap-3 min-w-0">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[rgba(234,88,12,0.15)]">
                <CalendarIcon className="h-5 w-5 text-[#9a3412]" />
              </div>
              <div className="min-w-0">
                <h3 className="truncate text-[18px] font-bold leading-tight text-[var(--app-text-85)]">
                  {experimentalBookingModalContext === "experimental" &&
                  editingExperimentalLead &&
                  (editingExperimentalLead as any)?.experimental_class_booking?.status === "scheduled"
                    ? "Reagendamento de aula"
                    : "Agendamento de aula"}
                </h3>
                <div className="mt-0.5 text-[12px] text-[var(--app-text-55)]">
                  Selecione dia e horário para a aula.
                </div>
              </div>
            </div>
            <button
              type="button"
              disabled={savingExperimentalLeadId !== null}
              onClick={handleCloseExperimentalBooking}
              aria-label="Fechar"
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] text-[var(--app-text-70)] hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-60"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-5 space-y-4">
            {loadingExperimentalAvailability ? (
              <div className="flex items-center justify-center gap-2 rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 py-8 text-[13px] text-[var(--app-text-70)]">
                <Loader2 className="h-4 w-4 animate-spin text-[#ea580c]" />
                Carregando disponibilidade...
              </div>
            ) : (
              <>
                <div className="space-y-2">
                  <div className="flex items-center gap-3">
                    <label className="text-xs font-semibold text-[var(--app-text-70)]">
                      Dias disponíveis
                    </label>
                  </div>

                  {!experimentalAvailability?.dates?.length ? (
                    <div className="rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 py-6 text-[13px] text-[var(--app-text-55)]">
                      No momento, não há dias disponíveis para aula experimental até o fim do mês atual.
                    </div>
                  ) : (
                    <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-5">
                      {experimentalAvailability.dates.map((dateOption) => {
                        const dateId = String(dateOption?.id ?? "");
                        if (!dateId) return null;
                        const dayLabel = String(dateOption?.dayLabel ?? dateId).slice(0, 6);
                        const displayLabel = String(dateOption?.displayLabel ?? "").trim();
                        const slotCount = Number(dateOption?.slotCount ?? 0);
                        const isSelected = selectedExperimentalDateId === dateId;
                        const dateRaw = String(dateOption?.leadDate ?? dateId ?? "").slice(0, 10);
                        let weekdayShort = displayLabel
                          ? displayLabel.split(",")[0]?.trim() ?? ""
                          : "";
                        if (!weekdayShort || /^\d+$/.test(weekdayShort.replace(/\s/g, "")) || weekdayShort.length > 4) {
                          try {
                            if (/^\d{4}-\d{2}-\d{2}$/.test(dateRaw)) {
                              const d = new Date(dateRaw + "T12:00:00Z");
                              weekdayShort = new Intl.DateTimeFormat("pt-BR", { weekday: "short", timeZone: "UTC" })
                                .format(d)
                                .replace(/\./g, "")
                                .slice(0, 3)
                                .toLowerCase();
                              weekdayShort =
                                weekdayShort.charAt(0).toUpperCase() + weekdayShort.slice(1);
                            }
                          } catch {}
                        }
                        if (!weekdayShort) weekdayShort = "Dia";
                        return (
                          <button
                            key={dateId}
                            type="button"
                            onClick={() => {
                              setSelectedExperimentalDateId(dateId);
                              setSelectedExperimentalSlotId(null);
                            }}
                            className={
                              "flex min-h-[76px] flex-col items-center justify-center gap-1 rounded-2xl border px-2 py-2 text-center transition duration-150 " +
                              (isSelected
                                ? "!border-transparent !bg-[#ea580c] !text-white shadow-md"
                                : "border-[var(--app-border)] bg-[var(--app-solid-surface)] text-[var(--app-text-85)] hover:border-[#ea580c]/35 hover:bg-[var(--app-hover)] hover:text-[var(--app-text-90)]")
                            }
                          >
                            <div className={
                              "text-[11px] uppercase tracking-wide font-semibold " +
                              (isSelected ? "!text-white/95" : "text-[var(--app-text-50)]")
                            }>
                              {weekdayShort}
                            </div>
                            <div className={
                              "text-[20px] font-semibold leading-none " +
                              (isSelected ? "!text-white" : "text-[var(--app-text-92)]")
                            }>
                              {dayLabel}
                            </div>
                            <div className={
                              "text-[10px] font-semibold " +
                              (isSelected ? "!text-white/90" : "text-[var(--app-text-55)]")
                            }>
                              {slotCount > 0
                                ? `${slotCount} ${slotCount === 1 ? "horário" : "horários"}`
                                : "—"}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="space-y-2">
                  <label className="text-xs font-semibold text-[var(--app-text-70)]">
                    Horários disponíveis
                  </label>

                  {!selectedExperimentalDateId ? (
                    <div className="rounded-2xl border border-dashed border-[var(--app-border)] bg-[var(--app-solid-surface)] px-4 py-5 text-center text-[12px] font-medium text-[var(--app-text-55)]">
                      Selecione o dia primeiro.
                    </div>
                  ) : (
                    ((() => {
                      const selectedDate = (experimentalAvailability?.dates ?? []).find(
                        (d) => String(d?.id ?? "") === selectedExperimentalDateId,
                      );
                      const keyForSlots = String(selectedDate?.id ?? selectedExperimentalDateId ?? "");
                      const slots = Array.isArray(experimentalAvailability?.slotsByDate?.[keyForSlots])
                        ? (experimentalAvailability!.slotsByDate[keyForSlots] as any[])
                        : [];
                      if (!slots.length) {
                        return (
                          <div className="rounded-2xl border border-dashed border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 py-4 text-center text-[13px] text-[var(--app-text-55)]">
                            Não há horários livres para este dia. Selecione outro dia disponível.
                          </div>
                        );
                      }
                      return (
                        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-5">
                          {slots.map((slot) => {
                            const slotId = String(slot?.id ?? "");
                            if (!slotId) return null;
                            const label = String(slot?.displayLabel ?? slot?.leadTime ?? "").trim();
                            const isSelected = selectedExperimentalSlotId === slotId;
                            return (
                              <button
                                key={slotId}
                                type="button"
                                onClick={() => setSelectedExperimentalSlotId(slotId)}
                                className={
                                  "flex h-12 items-center justify-center rounded-2xl border px-2 text-[15px] font-semibold transition duration-150 " +
                                  (isSelected
                                    ? "!border-transparent !bg-[#ea580c] !text-white shadow-md"
                                    : "border-[var(--app-border)] bg-[var(--app-solid-surface)] text-[var(--app-text-85)] hover:border-[#ea580c]/35 hover:bg-[var(--app-hover)] hover:text-[var(--app-text-90)]")
                                }
                              >
                                {label || "Horário"}
                              </button>
                            );
                          })}
                        </div>
                      );
                    })())
                  )}
                </div>
              </>
            )}

            <div className="mt-2 flex shrink-0 flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end">
              <button
                type="button"
                onClick={handleCloseExperimentalBooking}
                disabled={savingExperimentalLeadId !== null}
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-5 text-[13px] font-semibold text-[var(--app-text-85)] hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-60"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={
                  loadingExperimentalAvailability ||
                  savingExperimentalLeadId !== null ||
                  !experimentalAvailability?.dates?.length ||
                  !selectedExperimentalDateId ||
                  !selectedExperimentalSlotId
                }
                onClick={() => void handleSaveExperimentalBooking()}
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-transparent bg-[#ea580c] px-5 text-[13px] font-semibold !text-white shadow-none hover:bg-[#c2410c] active:bg-[#9a3412] transition-colors disabled:cursor-not-allowed disabled:opacity-60"
              >
                {savingExperimentalLeadId !== null ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Salvando...
                  </>
                ) : (
                  "Salvar aula"
                )}
              </button>
            </div>
          </div>
        </div>
      </AppModal>

      {/* Modal MAIS INFORMAÇÕES: Resumo do agendamento aula experimental (só quando existe) */}
      <AppModal
        open={isExpInfoOpen}
        onClose={handleCloseExpInfo}
        size="md"
        position="center"
        zIndexClass="z-[400]"
        fullScreenOnMobile={false}
        closeOnBackdrop={true}
        closeOnEscape={true}
      >
        <div className="flex w-full flex-col gap-0">
          <div className="flex shrink-0 items-center justify-between gap-3 pb-1">
            <div className="flex items-center gap-3 min-w-0">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[rgba(234,88,12,0.15)]">
                <Info className="h-5 w-5 text-[#9a3412]" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <h3 className="truncate text-[18px] font-bold leading-tight text-[var(--app-text-85)]">
                  Agendamento da aula
                </h3>
                <div className="mt-0.5 text-[12px] text-[var(--app-text-55)]">
                  Resumo completo do horário marcado para a aula.
                </div>
              </div>
            </div>
            <button
              type="button"
              aria-label="Fechar"
              onClick={handleCloseExpInfo}
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] text-[var(--app-text-70)] hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-60"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-5 space-y-4">
            {(() => {
              const lead = expInfoLead ?? selectedLead;
              if (!lead) {
                return (
                  <div className="rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 py-6 text-[13px] text-[var(--app-text-55)]">
                    Dados indisponíveis no momento.
                  </div>
                );
              }

              const bookingObj =
                (lead as any)?.experimental_class_booking ??
                (lead as any)?.future_experimental_class_booking ??
                null;
              const bookingStatus = String((bookingObj as any)?.status ?? "").trim().toLowerCase();
              const bookingHasId = Boolean(String((bookingObj as any)?.id ?? "").trim());
              const bookingSourceRaw = String((bookingObj as any)?.source ?? "").trim().toLowerCase();
              const bookingIsNotDraft = bookingHasId && bookingSourceRaw !== "draft";
              const latestCancelledAt = String(
                (lead as any)?.latest_experimental_class_cancelled_at ?? "",
              ).trim();
              const hasLatestCancelledMarker =
                Boolean(latestCancelledAt) && latestCancelledAt !== "null";

              const leadFlatProfDate = hasLatestCancelledMarker
                ? ""
                : String((lead as any)?.experimental_class_professor_date ?? "").slice(0, 10).trim();
              const leadFlatProfTime = hasLatestCancelledMarker
                ? ""
                : String((lead as any)?.experimental_class_professor_time ?? "").trim();
              const bookingProfDate =
                bookingObj && bookingHasId && bookingIsNotDraft && bookingStatus !== "cancelled"
                  ? String((bookingObj as any)?.professor_date ?? "").slice(0, 10).trim()
                  : "";
              const bookingProfTime =
                bookingObj && bookingHasId && bookingIsNotDraft && bookingStatus !== "cancelled"
                  ? String((bookingObj as any)?.professor_time ?? "").trim()
                  : "";
              const futureBookingProfDate =
                (lead as any)?.future_experimental_class_booking &&
                String(
                  ((lead as any).future_experimental_class_booking as any)?.status ?? "",
                ).trim().toLowerCase() !== "cancelled"
                  ? String(
                      ((lead as any).future_experimental_class_booking as any)?.professor_date ??
                        "",
                    )
                      .slice(0, 10)
                      .trim()
                  : "";
              const futureBookingProfTime =
                (lead as any)?.future_experimental_class_booking &&
                String(
                  ((lead as any).future_experimental_class_booking as any)?.status ?? "",
                ).trim().toLowerCase() !== "cancelled"
                  ? String(
                      ((lead as any).future_experimental_class_booking as any)?.professor_time ??
                        "",
                    ).trim()
                  : "";
              const bestProfDate = leadFlatProfDate || bookingProfDate || futureBookingProfDate;
              const bestProfTime = leadFlatProfTime || bookingProfTime || futureBookingProfTime;

              const leadFlatLeadDate = hasLatestCancelledMarker
                ? ""
                : String((lead as any)?.experimental_class_lead_date ?? "").trim();
              const leadFlatLeadTime = hasLatestCancelledMarker
                ? ""
                : String((lead as any)?.experimental_class_lead_time ?? "").trim();
              const bookingLeadDate =
                bookingObj && bookingHasId && bookingIsNotDraft && bookingStatus !== "cancelled"
                  ? String((bookingObj as any)?.lead_date ?? "").trim()
                  : "";
              const bookingLeadTime =
                bookingObj && bookingHasId && bookingIsNotDraft && bookingStatus !== "cancelled"
                  ? String((bookingObj as any)?.lead_time ?? "").trim()
                  : "";
              const futureBookingLeadDate =
                (lead as any)?.future_experimental_class_booking &&
                String(
                  ((lead as any).future_experimental_class_booking as any)?.status ?? "",
                ).trim().toLowerCase() !== "cancelled"
                  ? String(
                      ((lead as any).future_experimental_class_booking as any)?.lead_date ??
                        "",
                    ).trim()
                  : "";
              const futureBookingLeadTime =
                (lead as any)?.future_experimental_class_booking &&
                String(
                  ((lead as any).future_experimental_class_booking as any)?.status ?? "",
                ).trim().toLowerCase() !== "cancelled"
                  ? String(
                      ((lead as any).future_experimental_class_booking as any)?.lead_time ??
                        "",
                    ).trim()
                  : "";
              const bestLeadDate = leadFlatLeadDate || bookingLeadDate || futureBookingLeadDate;
              const bestLeadTime = leadFlatLeadTime || bookingLeadTime || futureBookingLeadTime;

              let leadDateRaw = "";
              let leadTimeRaw = "";
              if (bestProfDate && bestProfTime) {
                try {
                  const leadEffectiveTz = deriveLeadEffectiveTimeZone(lead);
                  const utcIso = zonedDateTimeToUtcIso({
                    date: bestProfDate,
                    time: bestProfTime,
                    timeZone: ATENDIMENTO_PROFESSOR_TIME_ZONE,
                  });
                  if (utcIso) {
                    leadDateRaw = extractLocalDateFromUtcIso(utcIso, leadEffectiveTz);
                    leadTimeRaw = extractLocalTimeFromUtcIso(utcIso, leadEffectiveTz);
                  }
                } catch {
                  leadDateRaw = "";
                  leadTimeRaw = "";
                }
              }
              if (!leadDateRaw || !leadTimeRaw) {
                leadDateRaw = bestLeadDate;
                leadTimeRaw = bestLeadTime;
              }

              const profDateRaw = bestProfDate;
              const profTimeRaw = bestProfTime;
              const formatTime = (raw: string) => {
                if (!raw) return "—";
                const clean = raw.replace(/h/gi, "").trim();
                return clean ? `${clean}h` : "—";
              };

              return (
                <div className="overflow-hidden rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] p-4 space-y-3">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-4 py-3 space-y-1">
                      <div className="text-[11px] font-bold uppercase tracking-wide text-[var(--app-text-50)]">
                        Dia (aluno)
                      </div>
                      <div className="text-[15px] font-semibold text-[var(--app-text-88)]">
                        {leadDateRaw ? formatAtendimentoDate(leadDateRaw) : "—"}
                      </div>
                    </div>
                    <div className="rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-4 py-3 space-y-1">
                      <div className="text-[11px] font-bold uppercase tracking-wide text-[var(--app-text-50)]">
                        Horário (aluno)
                      </div>
                      <div className="text-[15px] font-semibold text-[var(--app-text-88)]">
                        {formatTime(leadTimeRaw)}
                      </div>
                    </div>
                    <div className="rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-4 py-3 space-y-1">
                      <div className="text-[11px] font-bold uppercase tracking-wide text-[var(--app-text-50)]">
                        Dia (professor)
                      </div>
                      <div className="text-[15px] font-semibold text-[var(--app-text-88)]">
                        {profDateRaw ? formatAtendimentoDate(profDateRaw) : "—"}
                      </div>
                    </div>
                    <div className="rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-4 py-3 space-y-1">
                      <div className="text-[11px] font-bold uppercase tracking-wide text-[var(--app-text-50)]">
                        Horário (professor)
                      </div>
                      <div className="text-[15px] font-semibold text-[var(--app-text-88)]">
                        {formatTime(profTimeRaw)}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })()}

            <div className="mt-2 flex shrink-0 flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end">
              <button
                type="button"
                onClick={handleCloseExpInfo}
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-5 text-[13px] font-semibold text-[var(--app-text-85)] hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-60"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      </AppModal>

      <AppModal
        open={isRecurringInfoOpen}
        onClose={handleCloseRecurringInfo}
        size="md"
        position="center"
        zIndexClass="z-[400]"
        fullScreenOnMobile={false}
        closeOnBackdrop={true}
        closeOnEscape={true}
      >
        <div className="flex w-full flex-col gap-0">
          <div className="flex shrink-0 items-center justify-between gap-3 pb-1">
            <div className="flex items-center gap-3 min-w-0">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[rgba(37,99,235,0.15)]">
                <Info className="h-5 w-5 text-[#1d4ed8]" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <h3 className="truncate text-[18px] font-bold leading-tight text-[var(--app-text-85)]">
                  Agendamento da aula
                </h3>
                <div className="mt-0.5 text-[12px] text-[var(--app-text-55)]">
                  Resumo completo do horário marcado para a aula.
                </div>
              </div>
            </div>
            <button
              type="button"
              aria-label="Fechar"
              onClick={handleCloseRecurringInfo}
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] text-[var(--app-text-70)] hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-60"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-5 space-y-4">
            {(() => {
              const lead = recurringInfoLead ?? selectedLead;
              const recurringInfo = lead ? buildRecurringScheduleDisplayInfo(lead) : null;
              const formatTime = (raw: string) => {
                const formatted = formatRecurringCardTime(raw);
                return formatted || "—";
              };

              if (!lead || !recurringInfo) {
                return (
                  <div className="rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] px-4 py-6 text-[13px] text-[var(--app-text-55)]">
                    Dados indisponíveis no momento.
                  </div>
                );
              }

              return (
                <div className="overflow-hidden rounded-2xl border border-[var(--app-border)] bg-[var(--app-solid-surface-2)] p-4 space-y-3">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-4 py-3 space-y-1">
                      <div className="text-[11px] font-bold uppercase tracking-wide text-[var(--app-text-50)]">
                        Dia (aluno)
                      </div>
                      <div className="text-[15px] font-semibold text-[var(--app-text-88)]">
                        {recurringInfo.leadDateRaw ? formatAtendimentoDate(recurringInfo.leadDateRaw) : "—"}
                      </div>
                    </div>
                    <div className="rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-4 py-3 space-y-1">
                      <div className="text-[11px] font-bold uppercase tracking-wide text-[var(--app-text-50)]">
                        Horário (aluno)
                      </div>
                      <div className="text-[15px] font-semibold text-[var(--app-text-88)]">
                        {formatTime(recurringInfo.leadTimeRaw)}
                      </div>
                    </div>
                    <div className="rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-4 py-3 space-y-1">
                      <div className="text-[11px] font-bold uppercase tracking-wide text-[var(--app-text-50)]">
                        Dia (professor)
                      </div>
                      <div className="text-[15px] font-semibold text-[var(--app-text-88)]">
                        {recurringInfo.professorDateRaw ? formatAtendimentoDate(recurringInfo.professorDateRaw) : "—"}
                      </div>
                    </div>
                    <div className="rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-4 py-3 space-y-1">
                      <div className="text-[11px] font-bold uppercase tracking-wide text-[var(--app-text-50)]">
                        Horário (professor)
                      </div>
                      <div className="text-[15px] font-semibold text-[var(--app-text-88)]">
                        {formatTime(recurringInfo.professorTimeRaw)}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })()}

            <div className="mt-2 flex shrink-0 flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end">
              <button
                type="button"
                onClick={handleCloseRecurringInfo}
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-5 text-[13px] font-semibold text-[var(--app-text-85)] hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-60"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      </AppModal>

      <AppModal
        open={isEditSenhaOpen}
        onClose={handleCloseEditSenha}
        size="md"
        closeOnBackdrop={!editSenhaSaving}
        closeOnEscape={!editSenhaSaving}
      >
        <form
          className="flex w-full flex-col gap-0"
          onSubmit={(e) => {
            e.preventDefault();
            void handleSaveEditSenha();
          }}
        >
          <div className="flex shrink-0 items-center justify-between gap-3 pb-1">
            <div className="flex items-center gap-3 min-w-0">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[rgba(234,88,12,0.15)]">
                <Pencil className="h-5 w-5 text-[#9a3412]" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <h3 className="truncate text-[18px] font-bold leading-tight text-[var(--app-text-85)]">
                  Editar senha
                </h3>
                <div className="mt-0.5 text-[12px] text-[var(--app-text-55)]">
                  Atualize a senha de acesso ao fluxo de matrícula.
                </div>
              </div>
            </div>
            <button
              type="button"
              aria-label="Fechar"
              onClick={handleCloseEditSenha}
              disabled={editSenhaSaving}
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--app-border)] bg-[var(--app-solid-surface)] text-[var(--app-text-70)] hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-60"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-5 w-full space-y-4">
            <div className="space-y-2">
              <label className="text-xs font-semibold text-[var(--app-text-70)]">
                Senha
                <span className="ml-2 font-normal text-[var(--app-text-45)]">(mín. 4 caracteres, obrigatório)</span>
              </label>
              <input
                autoFocus
                type="text"
                required
                minLength={4}
                value={editSenhaValue}
                onChange={(e) => setEditSenhaValue(e.target.value)}
                placeholder="Digite a senha do aluno..."
                disabled={editSenhaSaving}
                className="min-h-[44px] w-full rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-4 py-3 text-[14px] font-semibold text-[var(--app-text-90)] placeholder:text-[var(--app-text-45)] focus:border-[var(--app-ring)] focus:outline-none focus:ring-4 focus:ring-[var(--app-ring)]/10 disabled:cursor-not-allowed disabled:opacity-60"
              />
            </div>
          </div>

          <div className="mt-5 flex shrink-0 flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end">
            <button
              type="button"
              onClick={handleCloseEditSenha}
              disabled={editSenhaSaving}
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[var(--app-border)] bg-[var(--app-solid-surface)] px-5 text-[13px] font-semibold text-[var(--app-text-85)] hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-60"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={editSenhaSaving || String(editSenhaValue ?? "").trim().length < 4}
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-transparent bg-[#ea580c] px-5 text-[13px] font-semibold !text-white shadow-none transition-colors hover:bg-[#c2410c] active:bg-[#9a3412] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {editSenhaSaving ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : null}
              Salvar
            </button>
          </div>
        </form>
      </AppModal>
    </div>
  );
}
