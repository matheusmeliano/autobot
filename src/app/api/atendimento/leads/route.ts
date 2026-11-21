import { ATENDIMENTO_PROFESSOR_TIME_ZONE, isZapiInternalBlocklistedPhone } from "@/lib/atendimento/constants";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import {
  requireAtendimentoUser,
  resolveRecurringDisplayOccurrenceMap,
} from "@/lib/atendimento/server";
import {
  calculateDisplayRecurringOccurrence,
  calculatePastRecurringOccurrences,
  resolveRecurringOccurrenceSearchFromDate,
} from "@/lib/atendimento/experimentalClass";
import {
  loadHiddenWhatsAppPhoneBlocklist,
  phoneIsInHiddenBrazilianBlocklist,
} from "@/lib/painelHiddenPhones";
import { resolveLeadTimeZoneFromRecord } from "@/lib/timezone";

function isExperimentalClassBookingsTableUnavailable(error: unknown) {
  const code = String((error as any)?.code ?? "").trim();
  const message = String((error as any)?.message ?? "");
  return (
    code === "42P01" ||
    code === "PGRST205" ||
    /relation .*atendimento_experimental_class_bookings.*does not exist/i.test(message) ||
    /could not find the table .*atendimento_experimental_class_bookings.* in the schema cache/i.test(message)
  );
}

function isExperimentalClassBookingsLessonLinkColumnUnavailable(error: unknown) {
  const code = String((error as any)?.code ?? "").trim();
  const message = String((error as any)?.message ?? "");
  return (
    code === "42703" ||
    code === "PGRST204" ||
    /column .*lesson_link.* does not exist/i.test(message) ||
    /could not find the 'lesson_link' column of 'atendimento_experimental_class_bookings' in the schema cache/i.test(
      message,
    )
  );
}

function hasRecurringManualConfigSignal(row: any): boolean {
  return Boolean(
    String(row?.recurring_class_weekday ?? "").trim() ||
      String(row?.recurring_class_weekday_label ?? "").trim() ||
      String(row?.recurring_class_professor_time ?? "").trim() ||
      String(row?.recurring_class_lead_time ?? "").trim() ||
      String(row?.recurring_class_professor_name ?? "").trim() ||
      String(row?.recurring_class_professor_phone ?? "").trim(),
  );
}

function shouldSuppressExperimentalDataForLead(row: any): boolean {
  const recurringStatusRaw = String(row?.recurring_class_status ?? "").trim().toLowerCase();
  const contractStatusRaw = String(row?.contract_status ?? "").trim().toLowerCase();
  const paymentStatusRaw = String(row?.payment_status ?? "").trim().toLowerCase();
  const paymentConfirmedAtRaw = String(row?.payment_confirmed_at ?? "").trim();
  const recurringPaymentStatusRaw = String(row?.recurring_payment_status ?? "").trim().toLowerCase();
  const recurringPaymentConfirmedAtRaw = String(row?.recurring_payment_confirmed_at ?? "").trim();
  const enrollmentNumberRaw = String(row?.enrollment_number ?? "").trim();
  const regStepRaw = Number(row?.recurring_registration_step ?? NaN);
  const regStepOk = Number.isFinite(regStepRaw) && regStepRaw >= 1;
  const hasRecurringPassword =
    Boolean(String(row?.recurring_registration_password ?? "").trim()) ||
    Boolean(String(row?.signup_password_raw_temp ?? "").trim());
  const recurringGroupAssigned =
    Boolean(String(row?.recurring_class_group_pair_id ?? "").trim()) &&
    String(row?.recurring_class_group_status ?? "").trim().toLowerCase() !== "removed";
  const recurringManualConfigStarted = hasRecurringManualConfigSignal(row);
  const matriculaConcluida =
    paymentStatusRaw === "confirmado" ||
    paymentStatusRaw === "matriculado" ||
    paymentStatusRaw === "pago" ||
    recurringPaymentStatusRaw === "confirmado" ||
    recurringPaymentStatusRaw === "matriculado" ||
    recurringPaymentStatusRaw === "pago" ||
    Boolean(paymentConfirmedAtRaw && paymentConfirmedAtRaw !== "null") ||
    Boolean(recurringPaymentConfirmedAtRaw && recurringPaymentConfirmedAtRaw !== "null") ||
    Boolean(enrollmentNumberRaw);
  const recurringContractStarted =
    contractStatusRaw === "coletando_dados" ||
    contractStatusRaw === "aguardando_aceite" ||
    contractStatusRaw === "assinado" ||
    Boolean(String(row?.contract_signed_at ?? "").trim()) ||
    Boolean(String(row?.contract_pdf_url ?? "").trim());
  const recurringStageStarted =
    recurringGroupAssigned ||
    recurringManualConfigStarted ||
    recurringStatusRaw === "cadastro_plataforma_pendente" ||
    recurringStatusRaw === "confirmado" ||
    recurringContractStarted;
  return regStepOk || hasRecurringPassword || matriculaConcluida || recurringStageStarted;
}

function datePlusNDaysIso(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() + n);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function getLeadSortTime(row: any) {
  const candidates = [
    row?.created_at,
    row?.updated_at,
    row?.conversation?.updated_at,
    row?.conversation?.last_message_at,
    row?.last_interaction_at,
  ];

  for (const candidate of candidates) {
    const time = new Date(String(candidate ?? "")).getTime();
    if (Number.isFinite(time) && time > 0) return time;
  }

  return 0;
}

export async function GET(req: Request) {
  const auth = await requireAtendimentoUser();
  if (!auth.ok) {
    return Response.json({ ok: false, error: "forbidden" }, { status: 403 });
  }

  const { searchParams } = new URL(req.url);
  const q = String(searchParams.get("q") ?? "").trim().toLowerCase();
  const status = String(searchParams.get("status") ?? "").trim().toLowerCase();
  const stage = String(searchParams.get("stage") ?? "").trim().toLowerCase();
  const admin = createSupabaseAdminClient();

  const { data: leads, error } = await admin
    .from("atendimento_leads")
    .select("*")
    .eq("assigned_user_email", "atendimento.usa.music@gmail.com")
    .order("created_at", { ascending: false })
    .limit(300);

  if (error) {
    return Response.json({ ok: false, error: error.message }, { status: 500 });
  }

  const hiddenBlocklist = await loadHiddenWhatsAppPhoneBlocklist({ supabaseAdmin: admin });

  const leadRows = (leads ?? [])
    .filter((row: any) => !phoneIsInHiddenBrazilianBlocklist(String(row?.phone ?? ""), hiddenBlocklist)) as any[];
  const leadIds = leadRows.map((row) => String(row.id ?? "")).filter(Boolean);
  const conversationsByLeadId = new Map<string, any>();
  const bookingsByLeadId = new Map<string, any>();
  const bookingsByLeadIdIncludingCancelled = new Map<string, any>();
  const bookingsById = new Map<string, any>();
  const latestBookingByLeadId = new Map<string, any>();
  const futureExperimentalBookingByLeadId = new Map<string, any>();
  const cancelledLeadBookingIds = new Set<string>();
  const cancelledByHistoryLeadIds = new Set<string>();
  const cancelledAtByLeadId = new Map<string, string>();
  const cancelledActionByLeadId = new Map<string, string>();
  const cancelledProfessorSnapshotByLeadId = new Map<
    string,
    {
      name: string;
      phone: string;
      leadDate: string;
      leadTime: string;
      professorDate: string;
      professorTime: string;
      leadStartAt: string;
      professorStartAt: string;
      leadTimezone: string;
      professorTimezone: string;
      lessonLink: string;
    }
  >();
  const latestClassEventByLeadId = new Map<string, string>();

  const parseStartAtMs = (value: unknown): number => {
    const raw = String(value ?? "").trim();
    if (!raw) return 0;
    const t = new Date(raw).getTime();
    return Number.isFinite(t) && t > 0 ? t : 0;
  };
  const nowMs = Date.now();

  if (leadIds.length > 0) {
    const { data: conversations, error: conversationsError } = await admin
      .from("atendimento_conversations")
      .select("id, lead_id, public_link_id, channel, public_slug, bot_enabled, last_message_preview, last_message_at, created_at, updated_at")
      .in("lead_id", leadIds)
      .order("updated_at", { ascending: false });

    if (conversationsError) {
      return Response.json({ ok: false, error: conversationsError.message }, { status: 500 });
    }

    for (const conversation of conversations ?? []) {
      const leadId = String((conversation as any)?.lead_id ?? "");
      if (!leadId || conversationsByLeadId.has(leadId)) continue;
      conversationsByLeadId.set(leadId, conversation);
    }

    let bookings: any[] | null = null;
    let bookingsError: any = null;

    const bookingsSelectWithLessonLink =
      "id, lead_id, status, lesson_link, professor_timezone, lead_timezone, professor_date, professor_time, professor_start_at, lead_date, lead_time, lead_start_at, attendance_status, student_start_notification_sent_at, attendant_start_notification_sent_at, post_attendance_message_sent_at, created_at, updated_at";
    const bookingsSelectWithoutLessonLink =
      "id, lead_id, status, professor_timezone, lead_timezone, professor_date, professor_time, professor_start_at, lead_date, lead_time, lead_start_at, attendance_status, student_start_notification_sent_at, attendant_start_notification_sent_at, post_attendance_message_sent_at, created_at, updated_at";

    const bookingsWithLessonLinkResult = await admin
      .from("atendimento_experimental_class_bookings")
      .select(bookingsSelectWithLessonLink)
      .in("lead_id", leadIds)
      .order("updated_at", { ascending: false })
      .order("created_at", { ascending: false });

    if (bookingsWithLessonLinkResult.error && isExperimentalClassBookingsLessonLinkColumnUnavailable(bookingsWithLessonLinkResult.error)) {
      const bookingsWithoutLessonLinkResult = await admin
        .from("atendimento_experimental_class_bookings")
        .select(bookingsSelectWithoutLessonLink)
        .in("lead_id", leadIds)
        .order("updated_at", { ascending: false })
        .order("created_at", { ascending: false });

      bookings = bookingsWithoutLessonLinkResult.data as any[] | null;
      bookingsError = bookingsWithoutLessonLinkResult.error;
    } else {
      bookings = bookingsWithLessonLinkResult.data as any[] | null;
      bookingsError = bookingsWithLessonLinkResult.error;
    }

    if (bookingsError && !isExperimentalClassBookingsTableUnavailable(bookingsError)) {
      return Response.json({ ok: false, error: bookingsError.message }, { status: 500 });
    }

    for (const booking of bookings ?? []) {
      const leadId = String((booking as any)?.lead_id ?? "");
      const status = String((booking as any)?.status ?? "").trim().toLowerCase();
      if (!leadId) continue;
      const candidate = {
        ...(booking as any),
        lesson_link: String((booking as any)?.lesson_link ?? "").trim() || null,
        student_start_notification_sent_at: String((booking as any)?.student_start_notification_sent_at ?? "").trim() || null,
        attendant_start_notification_sent_at: String((booking as any)?.attendant_start_notification_sent_at ?? "").trim() || null,
        post_attendance_message_sent_at: String((booking as any)?.post_attendance_message_sent_at ?? "").trim() || null,
        attendance_status: String((booking as any)?.attendance_status ?? "").trim() || null,
        attendance_checked_at: null,
        professor_timezone: String((booking as any)?.professor_timezone ?? "").trim() || ATENDIMENTO_PROFESSOR_TIME_ZONE,
        source: "table",
      };
      const existingIncluding = bookingsByLeadIdIncludingCancelled.get(leadId);
      if (!existingIncluding) {
        bookingsByLeadIdIncludingCancelled.set(leadId, candidate);
      } else {
        const curStr = String(
          (existingIncluding as any)?.updated_at || (existingIncluding as any)?.created_at || "",
        );
        const newStr = String((booking as any).updated_at || (booking as any).created_at || "");
        if (newStr > curStr) {
          bookingsByLeadIdIncludingCancelled.set(leadId, candidate);
        }
      }
      if (status === "cancelled") {
        cancelledLeadBookingIds.add(leadId);
        continue;
      }
      if (!["scheduled", "booked", "attended", "no_show", "completed"].includes(status)) continue;
      const candidateMs = parseStartAtMs((booking as any).professor_start_at || (booking as any).lead_start_at);
      const current = bookingsByLeadId.get(leadId);
      const currentMs = current
        ? parseStartAtMs(current.professor_start_at || current.lead_start_at)
        : -1;
      if (!current || candidateMs > currentMs) {
        bookingsByLeadId.set(leadId, candidate);
      }
    }
    for (const booking of bookings ?? []) {
      const id = String((booking as any)?.id ?? "");
      if (id) {
        bookingsById.set(id, {
          ...(booking as any),
          lesson_link: String((booking as any)?.lesson_link ?? "").trim() || null,
          student_start_notification_sent_at: String((booking as any)?.student_start_notification_sent_at ?? "").trim() || null,
          attendant_start_notification_sent_at: String((booking as any)?.attendant_start_notification_sent_at ?? "").trim() || null,
          post_attendance_message_sent_at: String((booking as any)?.post_attendance_message_sent_at ?? "").trim() || null,
          attendance_status: String((booking as any)?.attendance_status ?? "").trim() || null,
          attendance_checked_at: null,
          professor_timezone: String((booking as any)?.professor_timezone ?? "").trim() || ATENDIMENTO_PROFESSOR_TIME_ZONE,
          source: "table",
        });
      }
    }

    for (const booking of bookings ?? []) {
      const leadId = String((booking as any)?.lead_id ?? "");
      const status = String((booking as any)?.status ?? "").trim().toLowerCase();
      if (!leadId) continue;
      if (status === "cancelled") continue;
      const candidate = {
        ...(booking as any),
        lesson_link: String((booking as any)?.lesson_link ?? "").trim() || null,
        student_start_notification_sent_at: String((booking as any)?.student_start_notification_sent_at ?? "").trim() || null,
        attendant_start_notification_sent_at: String((booking as any)?.attendant_start_notification_sent_at ?? "").trim() || null,
        post_attendance_message_sent_at: String((booking as any)?.post_attendance_message_sent_at ?? "").trim() || null,
        attendance_status: String((booking as any)?.attendance_status ?? "").trim() || null,
        attendance_checked_at: null,
        professor_timezone: String((booking as any)?.professor_timezone ?? "").trim() || ATENDIMENTO_PROFESSOR_TIME_ZONE,
        source: "table",
      };
      const candidateMs = parseStartAtMs(candidate.professor_start_at || candidate.lead_start_at);
      const current = latestBookingByLeadId.get(leadId);
      const currentMs = current
        ? parseStartAtMs(current.professor_start_at || current.lead_start_at)
        : 0;
      if (candidateMs > 0 && candidateMs < nowMs && candidateMs > currentMs) {
        latestBookingByLeadId.set(leadId, candidate);
      }
      if (candidateMs >= nowMs) {
        const curFuture = futureExperimentalBookingByLeadId.get(leadId);
        const curFutureMs = curFuture
          ? parseStartAtMs(curFuture.professor_start_at || curFuture.lead_start_at)
          : 0;
        if (curFutureMs <= 0 || (candidateMs > 0 && candidateMs < curFutureMs)) {
          futureExperimentalBookingByLeadId.set(leadId, candidate);
        }
      }
    }
  }

  const draftDateByLeadId = new Map<string, { professor_date: string; lead_date: string; label?: string | null; at: string } | null>();
  const draftTimeByLeadId = new Map<string, { professor_date: string; professor_time: string; lead_date: string; lead_time: string; professor_start_at: string; lead_start_at: string; at: string } | null>();
  const enrollmentNumberByHistory = new Map<string, string | null>();
  const recurringAutoConversionByLeadId = new Map<
    string,
    { assignedAt: string | null; autoConverted: boolean; removedAt: string | null; autoReverted: boolean }
  >();
  const paymentMetaByLeadId = new Map<string, {
    payment_status: "confirmado" | "nao_realizado" | "pendente_confirmacao" | null;
    payment_confirmed_at: string | null;
    payment_rejected_at: string | null;
    funnel_stage: string | null;
    status: string | null;
  }>();
  const recurringNotificationMetaByLeadId = new Map<string, {
    last_notified_occurrence_start_at: string | null;
  }>();
  const contractMetaByLeadId = new Map<string, {
    contract_signed_at: string | null;
    contract_status: "assinado" | "aguardando_aceite" | "coletando_dados" | string | null;
    contract_pdf_url: string | null;
    funnel_stage: string | null;
    status: string | null;
  }>();
  let allHistoryEvents: any[] | null = null;

  if (leadIds.length > 0) {
    const { data: historyEvents, error: historyError } = await admin
      .from("atendimento_history_events")
      .select("id, lead_id, event_type, conversation_id, created_at, details")
      .in("lead_id", leadIds)
      .in("event_type", [
        "experimental_class_date_selected",
        "experimental_class_time_selected",
        "experimental_class_scheduled",
        "experimental_class_cancelled",
        "experimental_class_link_updated",
        "experimental_class_student_start_notification_sent",
        "experimental_class_attendant_start_notification_sent",
        "experimental_class_attendance_confirmed",
        "experimental_class_attendance_follow_up_required",
        "enrollment_number_generated",
        "contrato_assinado",
        "recurring_payment_confirmed",
        "recurring_payment_rejected",
        "recurring_payment_intent_registered",
        "attendant_clicked_payment_sim",
        "attendant_clicked_payment_nao",
        "recurring_group_class_assigned",
        "recurring_group_class_member_removed",
        "recurring_class_attendant_start_notification_sent",
        "recurring_class_student_start_notification_sent",
        "recurring_class_registered_attendant_start_notification_sent",
        "recurring_class_attendant_start_notification_sent_manual",
        "recurring_class_student_start_notification_sent_manual",
        "recurring_class_registered_attendant_start_notification_sent_manual",
      ])
      .order("created_at", { ascending: false });

    if (historyError) {
      return Response.json({ ok: false, error: historyError.message }, { status: 500 });
    }

    allHistoryEvents = (historyEvents ?? []) as any[];
    const lessonLinkByLeadId = new Map<string, string | null>();
    for (const event of historyEvents ?? []) {
      const leadId = String((event as any)?.lead_id ?? "");
      if (!leadId) continue;
      const eventType = String((event as any)?.event_type ?? "").trim().toLowerCase();
      const eca = String((event as any)?.created_at ?? "").trim() || null;
      const details = ((event as any)?.details ?? {}) as Record<string, unknown>;
      if (
        eventType === "recurring_group_class_assigned" ||
        eventType === "recurring_group_class_member_removed"
      ) {
        const currentMeta = recurringAutoConversionByLeadId.get(leadId) ?? {
          assignedAt: null,
          autoConverted: false,
          removedAt: null,
          autoReverted: false,
        };
        const currentAssignedMs = Date.parse(String(currentMeta.assignedAt ?? "").trim());
        const currentRemovedMs = Date.parse(String(currentMeta.removedAt ?? "").trim());
        const eventMs = Date.parse(String(eca ?? "").trim());
        if (
          eventType === "recurring_group_class_assigned" &&
          (!Number.isFinite(currentAssignedMs) || (Number.isFinite(eventMs) && eventMs >= currentAssignedMs))
        ) {
          currentMeta.assignedAt = eca;
          currentMeta.autoConverted = Boolean(details?.auto_converted_from_experimental);
        }
        if (
          eventType === "recurring_group_class_member_removed" &&
          (!Number.isFinite(currentRemovedMs) || (Number.isFinite(eventMs) && eventMs >= currentRemovedMs))
        ) {
          currentMeta.removedAt = eca;
          currentMeta.autoReverted = Boolean(details?.auto_reverted_conversion);
        }
        recurringAutoConversionByLeadId.set(leadId, currentMeta);
      }
      if (!enrollmentNumberByHistory.has(leadId)) {
        const fromDetails = typeof details?.enrollment_number === "string" ? String(details.enrollment_number).trim() : "";
        if (fromDetails) {
          enrollmentNumberByHistory.set(leadId, fromDetails);
        } else if (eventType === "enrollment_number_generated") {
          const v = String((event as any)?.enrollment_number ?? details?.value ?? "").trim();
          if (v) enrollmentNumberByHistory.set(leadId, v);
        }
      }
      if (eventType === "experimental_class_cancelled") {
        cancelledByHistoryLeadIds.add(leadId);
        if (!cancelledAtByLeadId.has(leadId)) {
          cancelledAtByLeadId.set(leadId, String(eca ?? "").trim());
        }
        if (!cancelledActionByLeadId.has(leadId)) {
          cancelledActionByLeadId.set(
            leadId,
            String(details?.cancelled_action ?? "").trim().toLowerCase(),
          );
        }
        if (!cancelledProfessorSnapshotByLeadId.has(leadId)) {
          const n = String(details?.professor_name_before ?? "").trim();
          const p = String(details?.professor_phone_before ?? "").trim();
          const ld = String(details?.lead_date_before ?? "").trim();
          const lt = String(details?.lead_time_before ?? "").trim();
          const pd = String(details?.professor_date_before ?? "").trim();
          const pt = String(details?.professor_time_before ?? "").trim();
          const lsa = String(details?.lead_start_at_before ?? details?.lead_start_at ?? "").trim();
          const psa = String(
            details?.professor_start_at_before ?? details?.professor_start_at ?? "",
          ).trim();
          const ltz = String(details?.lead_timezone_before ?? details?.lead_timezone ?? "").trim();
          const ptz = String(
            details?.professor_timezone_before ?? details?.teacher_timezone ?? details?.professor_timezone ?? "",
          ).trim();
          const llink = String(details?.lesson_link_before ?? details?.lesson_link ?? "").trim();
          if (n || p || ld || lt || pd || pt || lsa || psa || ltz || ptz || llink) {
            cancelledProfessorSnapshotByLeadId.set(leadId, {
              name: n,
              phone: p,
              leadDate: ld,
              leadTime: lt,
              professorDate: pd,
              professorTime: pt,
              leadStartAt: lsa,
              professorStartAt: psa,
              leadTimezone: ltz,
              professorTimezone: ptz,
              lessonLink: llink,
            });
          }
        }
      }
      if (eventType.startsWith("experimental_class_") && !latestClassEventByLeadId.has(leadId)) {
        latestClassEventByLeadId.set(leadId, eventType);
      }
      if (
        !recurringNotificationMetaByLeadId.has(leadId) &&
        (
          eventType === "recurring_class_attendant_start_notification_sent" ||
          eventType === "recurring_class_student_start_notification_sent" ||
          eventType === "recurring_class_registered_attendant_start_notification_sent" ||
          eventType === "recurring_class_attendant_start_notification_sent_manual" ||
          eventType === "recurring_class_student_start_notification_sent_manual" ||
          eventType === "recurring_class_registered_attendant_start_notification_sent_manual"
        )
      ) {
        const startAt = String(details?.start_at ?? "").trim() || null;
        if (startAt) {
          recurringNotificationMetaByLeadId.set(leadId, {
            last_notified_occurrence_start_at: startAt,
          });
        }
      }
      const PAYMENT_PRIORITY: Record<string, number> = {
        confirmado: 100,
        nao_realizado: 50,
        pendente_confirmacao: 10,
      };
      const existingPayment = paymentMetaByLeadId.get(leadId);
      const existingRank = existingPayment?.payment_status
        ? PAYMENT_PRIORITY[existingPayment.payment_status] ?? 0
        : 0;
      let candidateStatus: "confirmado" | "nao_realizado" | "pendente_confirmacao" | null = null;
      let candidateConfirmedAt: string | null = null;
      let candidateRejectedAt: string | null = null;
      let candidateStage: string | null = null;
      let candidateLeadStatus: string | null = null;
      if (eventType === "recurring_payment_confirmed" || eventType === "attendant_clicked_payment_sim") {
        candidateStatus = "confirmado";
        candidateStage = "matriculado";
        candidateLeadStatus = "matriculado";
        candidateConfirmedAt =
          (typeof details?.confirmed_at === "string" ? String(details.confirmed_at).trim() : "") ||
          eca ||
          null;
      } else if (eventType === "recurring_payment_rejected" || eventType === "attendant_clicked_payment_nao") {
        candidateStatus = "nao_realizado";
        candidateStage = "pagamento_nao_realizado";
        candidateLeadStatus = "pagamento_nao_realizado";
        candidateRejectedAt =
          (typeof details?.rejected_at === "string" ? String(details.rejected_at).trim() : "") ||
          eca ||
          null;
      } else if (eventType === "recurring_payment_intent_registered") {
        candidateStatus = "pendente_confirmacao";
        candidateStage = "pagamento_pendente_confirmacao";
        candidateLeadStatus = "pagamento_pendente_confirmacao";
      }
      if (candidateStatus) {
        const candidateRank = PAYMENT_PRIORITY[candidateStatus] ?? 0;
        if (!existingPayment || candidateRank > existingRank) {
          paymentMetaByLeadId.set(leadId, {
            payment_status: candidateStatus,
            payment_confirmed_at: candidateConfirmedAt,
            payment_rejected_at: candidateRejectedAt,
            funnel_stage: candidateStage,
            status: candidateLeadStatus,
          });
        }
      }
      const CONTRACT_PRIORITY: Record<string, number> = {
        coletando_dados: 5, aguardando_aceite: 10, assinado: 20,
      };
      const existingContract = contractMetaByLeadId.get(leadId);
      const existingContractRank =
        CONTRACT_PRIORITY[String(existingContract?.contract_status ?? "").toLowerCase()] ?? 0;
      let candidateContractStatus: string | null = null;
      let candidateContractSignedAt: string | null = null;
      let candidateContractPdf: string | null = null;
      let candidateContractStage: string | null = null;
      let candidateContractLeadStatus: string | null = null;
      if (eventType === "contrato_assinado") {
        candidateContractStatus = "assinado";
        candidateContractStage = "contrato_assinado";
        candidateContractLeadStatus = "contrato_assinado";
        candidateContractSignedAt =
          (typeof details?.contract_signed_at === "string"
            ? String(details.contract_signed_at).trim()
            : "") ||
          (typeof details?.signed_at === "string" ? String(details.signed_at).trim() : "") ||
          eca ||
          null;
        candidateContractPdf =
          typeof details?.contract_pdf_url === "string"
            ? String(details.contract_pdf_url).trim()
            : null;
      } else if (eventType === "contrato_aguardando_aceite") {
        candidateContractStatus = "aguardando_aceite";
        candidateContractStage = "contrato_aguardando_aceite";
      } else if (eventType === "contrato_coletando_dados") {
        candidateContractStatus = "coletando_dados";
        candidateContractStage = "contrato_coletando_dados";
      }
      if (candidateContractStatus) {
        const cRank = CONTRACT_PRIORITY[String(candidateContractStatus).toLowerCase()] ?? 0;
        if (!existingContract || cRank > existingContractRank) {
          contractMetaByLeadId.set(leadId, {
            contract_status: candidateContractStatus,
            contract_signed_at: candidateContractSignedAt,
            contract_pdf_url: candidateContractPdf,
            funnel_stage: candidateContractStage,
            status: candidateContractLeadStatus,
          });
        }
      }
    }
    for (const event of historyEvents ?? []) {
      const leadId = String((event as any)?.lead_id ?? "");
      if (!leadId) continue;
      const details = ((event as any)?.details ?? {}) as Record<string, unknown>;
      const eventType = String((event as any)?.event_type ?? "").trim().toLowerCase();
      const eventCreatedAt = String((event as any)?.created_at ?? "").trim() || null;
      const lessonLink = String(details.lesson_link ?? "").trim() || null;

      if (eventType === "experimental_class_link_updated") {
        if (!lessonLinkByLeadId.has(leadId)) {
          lessonLinkByLeadId.set(leadId, lessonLink);
        }
        continue;
      }

      if (
        !bookingsByLeadId.has(leadId) &&
        eventType === "experimental_class_scheduled" &&
        !cancelledLeadBookingIds.has(leadId) &&
        !cancelledByHistoryLeadIds.has(leadId)
      ) {
        const bookingStatus = String(details.status ?? "").trim().toLowerCase() || "scheduled";
        if (bookingStatus === "cancelled") continue;
        bookingsByLeadId.set(leadId, {
          id: String((event as any)?.id ?? ""),
          status: bookingStatus,
          lesson_link: lessonLink,
          student_start_notification_sent_at: null,
          attendant_start_notification_sent_at: null,
          attendance_status: null,
          attendance_checked_at: null,
          professor_timezone: String(details.professor_timezone ?? "").trim() || ATENDIMENTO_PROFESSOR_TIME_ZONE,
          lead_timezone: String(details.lead_timezone ?? ""),
          professor_date: String(details.professor_date ?? ""),
          professor_time: String(details.professor_time ?? ""),
          professor_start_at: String(details.professor_start_at ?? ""),
          lead_date: String(details.lead_date ?? ""),
          lead_time: String(details.lead_time ?? ""),
          lead_start_at: String(details.lead_start_at ?? ""),
          conversation_id: String((event as any)?.conversation_id ?? ""),
          created_at: String((event as any)?.created_at ?? ""),
          source: "history",
        });
      }

      if (eventType === "experimental_class_scheduled" && !cancelledLeadBookingIds.has(leadId) && !cancelledByHistoryLeadIds.has(leadId)) {
        const bookingStatus = String(details.status ?? "").trim().toLowerCase() || "scheduled";
        if (bookingStatus !== "cancelled") {
          const historyCandidate = {
            id: String((event as any)?.id ?? ""),
            status: bookingStatus,
            lesson_link: lessonLink,
            student_start_notification_sent_at: null as null | string,
            attendant_start_notification_sent_at: null as null | string,
            attendance_status: null as null | string,
            attendance_checked_at: null as null | string,
            professor_timezone: String(details.professor_timezone ?? "").trim() || ATENDIMENTO_PROFESSOR_TIME_ZONE,
            lead_timezone: String(details.lead_timezone ?? ""),
            professor_date: String(details.professor_date ?? ""),
            professor_time: String(details.professor_time ?? ""),
            professor_start_at: String(details.professor_start_at ?? ""),
            lead_date: String(details.lead_date ?? ""),
            lead_time: String(details.lead_time ?? ""),
            lead_start_at: String(details.lead_start_at ?? ""),
            conversation_id: String((event as any)?.conversation_id ?? ""),
            created_at: String((event as any)?.created_at ?? ""),
            source: "history" as const,
          };
          const cMs = parseStartAtMs
            ? parseStartAtMs(historyCandidate.professor_start_at || historyCandidate.lead_start_at)
            : (() => {
                const v = String((historyCandidate.professor_start_at || historyCandidate.lead_start_at) ?? "").trim();
                if (!v) return 0;
                const t = new Date(v).getTime();
                return Number.isFinite(t) && t > 0 ? t : 0;
              })();
          const currentLatest = latestBookingByLeadId.get(leadId);
          const curMs = currentLatest
            ? (() => {
                const v = String((currentLatest.professor_start_at || currentLatest.lead_start_at) ?? "").trim();
                if (!v) return 0;
                const t = new Date(v).getTime();
                return Number.isFinite(t) && t > 0 ? t : 0;
              })()
            : 0;
          if (cMs > 0 && cMs < nowMs && cMs > curMs) {
            latestBookingByLeadId.set(leadId, historyCandidate);
          }
          if (cMs >= nowMs) {
            const curFuture = futureExperimentalBookingByLeadId.get(leadId);
            const curFutureMs = curFuture
              ? (() => {
                  const v = String((curFuture.professor_start_at || curFuture.lead_start_at) ?? "").trim();
                  if (!v) return 0;
                  const t = new Date(v).getTime();
                  return Number.isFinite(t) && t > 0 ? t : 0;
                })()
              : 0;
            if (curFutureMs <= 0 || (cMs > 0 && cMs < curFutureMs)) {
              futureExperimentalBookingByLeadId.set(leadId, historyCandidate);
            }
          }
        }
      }

      if (eventType === "experimental_class_date_selected" && !draftDateByLeadId.has(leadId)) {
        if (cancelledLeadBookingIds.has(leadId) || cancelledByHistoryLeadIds.has(leadId)) continue;
        draftDateByLeadId.set(leadId, {
          professor_date: String(details.professor_date ?? "").trim(),
          lead_date: String(details.lead_date ?? "").trim(),
          label: String(details.label ?? "").trim() || null,
          at: String(eventCreatedAt ?? ""),
        });
        continue;
      }
      if (eventType === "experimental_class_time_selected" && !draftTimeByLeadId.has(leadId)) {
        if (cancelledLeadBookingIds.has(leadId) || cancelledByHistoryLeadIds.has(leadId)) continue;
        draftTimeByLeadId.set(leadId, {
          professor_date: String(details.professor_date ?? "").trim(),
          professor_time: String(details.professor_time ?? "").trim(),
          lead_date: String(details.lead_date ?? "").trim(),
          lead_time: String(details.lead_time ?? "").trim(),
          professor_start_at: String(details.professor_start_at ?? "").trim(),
          lead_start_at: String(details.lead_start_at ?? "").trim(),
          at: String(eventCreatedAt ?? ""),
        });
        continue;
      }
    }

    for (const [leadId, lessonLink] of lessonLinkByLeadId.entries()) {
      const currentBooking = bookingsByLeadId.get(leadId);
      if (!currentBooking) continue;
      bookingsByLeadId.set(leadId, {
        ...currentBooking,
        lesson_link: lessonLink,
      });
    }

    const updateBookingAttendanceFromEvent = (
      maps: Array<Map<string, any>>,
      leadId: string,
      eventType: string,
      eventCreatedAt: string | null,
    ) => {
      for (const m of maps) {
        const current = m.get(leadId);
        if (!current) continue;
        if (
          eventType === "experimental_class_student_start_notification_sent" &&
          !String(current.student_start_notification_sent_at ?? "").trim()
        ) {
          m.set(leadId, { ...current, student_start_notification_sent_at: eventCreatedAt });
          continue;
        }
        if (
          eventType === "experimental_class_attendant_start_notification_sent" &&
          !String(current.attendant_start_notification_sent_at ?? "").trim()
        ) {
          m.set(leadId, { ...current, attendant_start_notification_sent_at: eventCreatedAt });
          continue;
        }
        if (
          eventType === "experimental_class_attendance_confirmed" &&
          !String(current.attendance_status ?? "").trim()
        ) {
          m.set(leadId, {
            ...current,
            attendance_status: "attended",
            attendance_checked_at: eventCreatedAt,
          });
          continue;
        }
        if (
          eventType === "experimental_class_attendance_follow_up_required" &&
          !String(current.attendance_status ?? "").trim()
        ) {
          m.set(leadId, {
            ...current,
            attendance_status: "no_show",
            attendance_checked_at: eventCreatedAt,
          });
        }
      }
    };

    for (const event of historyEvents ?? []) {
      const leadId = String((event as any)?.lead_id ?? "");
      if (!leadId) continue;
      const eventType = String((event as any)?.event_type ?? "").trim().toLowerCase();
      const eventCreatedAt = String((event as any)?.created_at ?? "").trim() || null;
      updateBookingAttendanceFromEvent(
        [bookingsByLeadId, latestBookingByLeadId, futureExperimentalBookingByLeadId],
        leadId,
        eventType,
        eventCreatedAt,
      );
    }
  }

function sectionTimestampMs(row: any, sectionName: "interessados" | "alunos" | "agendamentos" | "contratos", historyEvents: any[] | null): number {
  const candidates: number[] = [];
  const addTime = (raw: unknown) => {
    if (!raw) return;
    const t = new Date(String(raw)).getTime();
    if (Number.isFinite(t) && t > 0) candidates.push(t);
  };

  const leadId = String(row.id ?? "");
  const st = String(row.status ?? "").trim().toLowerCase();
  const fs = String(row.funnel_stage ?? "").trim().toLowerCase();
  const rcs = String(row.recurring_class_status ?? "").trim().toLowerCase();
  const cs = String(row.contract_status ?? "").trim().toLowerCase();

  if (sectionName === "interessados") {
    addTime(row.created_at);
    addTime(row.updated_at);
    addTime(row.conversation_created_at);
    addTime(row.conversation?.created_at);
    if (historyEvents?.length) {
      for (const ev of historyEvents) {
        if (String(ev.lead_id ?? "") !== leadId) continue;
        addTime(ev.created_at);
      }
    }
    if (!candidates.length) {
      const t = new Date(String(row.created_at ?? row.updated_at ?? "")).getTime();
      return Number.isFinite(t) && t > 0 ? t : Date.now();
    }
    // Interessados: primeira vez que surgiu (mais antigo).
    return Math.min(...candidates);
  }

  if (sectionName === "alunos" || sectionName === "agendamentos") {
    addTime(row.recurring_class_created_at);
    addTime(row.recurring_registration_created_at);
    addTime(row.contract_created_at);
    if (historyEvents?.length) {
      for (const ev of historyEvents) {
        if (String(ev.lead_id ?? "") !== leadId) continue;
        const eType = String(ev.event_type ?? "").trim().toLowerCase();
        if (
          eType === "experimental_class_date_selected" ||
          eType === "experimental_class_time_selected" ||
          eType === "experimental_class_scheduled" ||
          eType === "experimental_class_attendance_confirmed" ||
          eType === "experimental_class_attendance_follow_up_required" ||
          eType === "contract_init_requested" ||
          eType === "contract_field_submitted" ||
          eType === "contract_finalized"
        ) {
          addTime(ev.created_at);
        }
      }
    }
    // Momento da promocao para aluno/agendamento (ultima atualizacao
    // que alterou status/funnel/rcs para um valor pertencente a secao).
    if (
      st === "aluno" ||
      st === "contrato_coletando_dados" ||
      st === "contrato_aguardando_aceite" ||
      st === "contrato_assinado" ||
      st === "matricula_confirmada" ||
      st === "cadastro_recorrente_pendente_plataforma" ||
      fs === "aluno_recorrente_cadastrado" ||
      fs === "cadastro_recorrente_pendente_plataforma" ||
      fs === "contrato_coletando_dados" ||
      fs === "contrato_aguardando_aceite" ||
      fs === "contrato_assinado" ||
      fs === "matricula_confirmada" ||
      rcs === "cadastro_plataforma_pendente" ||
      rcs === "confirmado"
    ) {
      addTime(row.updated_at);
    }
    if (!candidates.length) {
      const t = new Date(String(row.created_at ?? row.updated_at ?? "")).getTime();
      return Number.isFinite(t) && t > 0 ? t : Date.now();
    }
    // Alunos/Agendamentos: quando efetivamente entrou na secao (mais novo).
    return Math.max(...candidates);
  }

  if (sectionName === "contratos") {
    addTime(row.contract_signed_at);
    addTime(row.contract_created_at);
    addTime(row.recurring_class_created_at);
    if (historyEvents?.length) {
      for (const ev of historyEvents) {
        if (String(ev.lead_id ?? "") !== leadId) continue;
        const eType = String(ev.event_type ?? "").trim().toLowerCase();
        if (
          eType === "contract_init_requested" ||
          eType === "contract_field_submitted" ||
          eType === "contract_finalized"
        ) {
          addTime(ev.created_at);
        }
      }
    }
    if (
      st === "contrato_coletando_dados" ||
      st === "contrato_aguardando_aceite" ||
      st === "contrato_assinado" ||
      fs === "contrato_coletando_dados" ||
      fs === "contrato_aguardando_aceite" ||
      fs === "contrato_assinado" ||
      cs === "coletando_dados" ||
      cs === "aguardando_aceite" ||
      cs === "assinado"
    ) {
      addTime(row.updated_at);
    }
    if (!candidates.length) {
      const t = new Date(String(row.created_at ?? row.updated_at ?? "")).getTime();
      return Number.isFinite(t) && t > 0 ? t : Date.now();
    }
    // Contratos: quando efetivamente entrou na secao (mais novo).
    return Math.max(...candidates);
  }

  const tFallback = new Date(String(row.created_at ?? row.updated_at ?? "")).getTime();
  return Number.isFinite(tFallback) && tFallback > 0 ? tFallback : Date.now();
}

  let rows = leadRows
    .map((row) => {
      const leadId = String(row.id ?? "");
      const interessadosTs = sectionTimestampMs(row, "interessados", allHistoryEvents);
      const alunosTs = sectionTimestampMs(row, "alunos", allHistoryEvents);
      const agendamentosTs = sectionTimestampMs(row, "agendamentos", allHistoryEvents);
      const contratosTs = sectionTimestampMs(row, "contratos", allHistoryEvents);
      const preferredBookingId = String((row as any)?.experimental_class_booking_id ?? "").trim();
      const preferredBooking = (() => {
        if (!preferredBookingId) return null;
        const b = bookingsById.get(preferredBookingId) ?? null;
        if (!b) return null;
        return b;
      })();
      const existingBookingRaw =
        preferredBooking ??
        bookingsByLeadId.get(leadId) ??
        bookingsByLeadIdIncludingCancelled.get(leadId) ??
        null;
      const existingBookingStatus = String((existingBookingRaw as any)?.status ?? "").trim().toLowerCase();
      const hasActiveExperimentalBooking = ["scheduled", "booked", "attended", "no_show", "completed"].includes(
        existingBookingStatus,
      );
      const isCancelledLead =
        !hasActiveExperimentalBooking &&
        (cancelledLeadBookingIds.has(leadId) || cancelledByHistoryLeadIds.has(leadId));
      const cancelledAt = isCancelledLead ? cancelledAtByLeadId.get(leadId) ?? null : null;
      const cancelledAction = cancelledActionByLeadId.get(leadId) ?? "";
      const shouldHideCancelledExperimentalSchedule =
        cancelledAction === "group_member_removed" || cancelledAction === "deleted_and_unlinked";
      const cancelledProfSnap = cancelledProfessorSnapshotByLeadId.get(leadId) ?? null;
      const snapProfName = String(cancelledProfSnap?.name ?? "").trim();
      const snapProfPhone = String(cancelledProfSnap?.phone ?? "").trim();
      const snapLeadDate = String(cancelledProfSnap?.leadDate ?? "").trim();
      const snapLeadTime = String(cancelledProfSnap?.leadTime ?? "").trim();
      const snapProfessorDate = String(cancelledProfSnap?.professorDate ?? "").trim();
      const snapProfessorTime = String(cancelledProfSnap?.professorTime ?? "").trim();
      const snapLeadStartAt = String(cancelledProfSnap?.leadStartAt ?? "").trim();
      const snapProfessorStartAt = String(cancelledProfSnap?.professorStartAt ?? "").trim();
      const snapLeadTimezone = String(cancelledProfSnap?.leadTimezone ?? "").trim();
      const snapProfessorTimezone = String(cancelledProfSnap?.professorTimezone ?? "").trim();
      const snapLessonLink = String(cancelledProfSnap?.lessonLink ?? "").trim();

      const existingBooking =
        existingBookingRaw ??
        (isCancelledLead && !shouldHideCancelledExperimentalSchedule
          ? ({
              id: "",
              status: "cancelled",
              lesson_link: snapLessonLink || null,
              student_start_notification_sent_at: null,
              attendant_start_notification_sent_at: null,
              attendance_status: null,
              attendance_checked_at: null,
              professor_timezone:
                snapProfessorTimezone ||
                ATENDIMENTO_PROFESSOR_TIME_ZONE,
              lead_timezone:
                snapLeadTimezone ||
                resolveLeadTimeZoneFromRecord({
                  lead: row as Record<string, unknown>,
                  fallbackTimeZone: String((row as any)?.timezone ?? "").trim() || null,
                }),
              professor_date: snapProfessorDate || "",
              professor_time: snapProfessorTime || "",
              professor_start_at: snapProfessorStartAt || "",
              lead_date: snapLeadDate || "",
              lead_time: snapLeadTime || "",
              lead_start_at: snapLeadStartAt || "",
              assigned_professor_name:
                String((row as any)?.experimental_class_professor_name ?? "").trim() ||
                snapProfName ||
                null,
              assigned_professor_phone:
                String((row as any)?.experimental_class_professor_phone ?? "").trim() ||
                snapProfPhone ||
                null,
              conversation_id: String((row as any)?.conversation_id ?? ""),
              created_at: cancelledAt || String(row.updated_at ?? row.created_at ?? ""),
              updated_at: cancelledAt || String(row.updated_at ?? row.created_at ?? ""),
              source: "cancelled_history",
              cancelled_action: "deleted_and_unlinked",
            } as any)
          : null);
      const hasAnyRealBooking = Boolean(existingBooking);
      const cleanDraftDate = isCancelledLead ? null : draftDateByLeadId.get(leadId) ?? null;
      const cleanDraftTime = isCancelledLead ? null : draftTimeByLeadId.get(leadId) ?? null;
      const mergedRowExperimentalClassStatus = isCancelledLead
        ? ""
        : String((row as any)?.experimental_class_status ?? "").trim();

      const rowExperimentalProfName = String((row as any)?.experimental_class_professor_name ?? "").trim();
      const rowExperimentalProfPhone = String((row as any)?.experimental_class_professor_phone ?? "").trim();
      const rowRecurringProfName = String((row as any)?.recurring_class_professor_name ?? "").trim();
      const rowRecurringProfPhone = String((row as any)?.recurring_class_professor_phone ?? "").trim();
      const bookingExpProfName = String((existingBooking as any)?.assigned_professor_name ?? "").trim();
      const bookingExpProfPhone = String((existingBooking as any)?.assigned_professor_phone ?? "").trim();
      const mergedExperimentalProfName =
        rowExperimentalProfName ||
        bookingExpProfName ||
        (shouldHideCancelledExperimentalSchedule ? "" : snapProfName) ||
        "";
      const mergedExperimentalProfPhone =
        rowExperimentalProfPhone ||
        bookingExpProfPhone ||
        (shouldHideCancelledExperimentalSchedule ? "" : snapProfPhone) ||
        "";
      const mergedRecurringProfName = rowRecurringProfName || "";
      const mergedRecurringProfPhone = rowRecurringProfPhone || "";

      const mergedProfessorDate =
        String((row as any)?.experimental_class_professor_date ?? "").trim() ||
        String((existingBooking as any)?.professor_date ?? "").trim() ||
        (isCancelledLead && !shouldHideCancelledExperimentalSchedule ? snapProfessorDate : "") ||
        (cleanDraftTime?.professor_date ?? "") ||
        (cleanDraftDate?.professor_date ?? "");
      const mergedLeadDate =
        String((row as any)?.experimental_class_lead_date ?? "").trim() ||
        String((existingBooking as any)?.lead_date ?? "").trim() ||
        (isCancelledLead && !shouldHideCancelledExperimentalSchedule ? snapLeadDate : "") ||
        (cleanDraftTime?.lead_date ?? "") ||
        (cleanDraftDate?.lead_date ?? "");
      const mergedProfessorTime =
        String((row as any)?.experimental_class_professor_time ?? "").trim() ||
        String((existingBooking as any)?.professor_time ?? "").trim() ||
        (isCancelledLead && !shouldHideCancelledExperimentalSchedule ? snapProfessorTime : "") ||
        (cleanDraftTime?.professor_time ?? "");
      const mergedLeadTime =
        String((row as any)?.experimental_class_lead_time ?? "").trim() ||
        String((existingBooking as any)?.lead_time ?? "").trim() ||
        (isCancelledLead && !shouldHideCancelledExperimentalSchedule ? snapLeadTime : "") ||
        (cleanDraftTime?.lead_time ?? "");
      const mergedProfessorStartAt =
        String((row as any)?.experimental_class_professor_start_at ?? "").trim() ||
        String((existingBooking as any)?.professor_start_at ?? "").trim() ||
        (isCancelledLead && !shouldHideCancelledExperimentalSchedule ? snapProfessorStartAt : "") ||
        (cleanDraftTime?.professor_start_at ?? "");
      const mergedLeadStartAt =
        String((row as any)?.experimental_class_lead_start_at ?? "").trim() ||
        String((existingBooking as any)?.lead_start_at ?? "").trim() ||
        (isCancelledLead && !shouldHideCancelledExperimentalSchedule ? snapLeadStartAt : "") ||
        (cleanDraftTime?.lead_start_at ?? "");
      const mergedStatus = isCancelledLead
        ? ""
        : mergedRowExperimentalClassStatus ||
          (existingBooking ? "booked" : cleanDraftTime ? "time_selected" : cleanDraftDate ? "date_selected" : "");

      const recWeekdayRaw = String((row as any)?.recurring_class_weekday ?? "").trim().toLowerCase();
      const recWeekdayOk = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"].includes(recWeekdayRaw);
      const recWeekdayLabel = String((row as any)?.recurring_class_weekday_label ?? "").trim();
      const recWeekdayLabelOk =
        /segunda|terça|terca|quarta|quinta|sexta|sabado|sábado|domingo|monday|tuesday|wednesday|thursday|friday|saturday|sunday/i.test(
          recWeekdayLabel,
        );
      const hasRecWeekdayAny = recWeekdayOk || recWeekdayLabelOk;
      const recTimeOk =
        Boolean(String((row as any)?.recurring_class_professor_time ?? "").trim()) ||
        Boolean(String((row as any)?.recurring_class_lead_time ?? "").trim());
      const recProfessorTime =
        String((row as any)?.recurring_class_professor_time ?? "").trim() ||
        String((row as any)?.recurring_class_lead_time ?? "").trim() ||
        "08:00";
      const recLeadTime =
        String((row as any)?.recurring_class_lead_time ?? "").trim() ||
        String((row as any)?.recurring_class_professor_time ?? "").trim() ||
        "08:00";
      const recProfessorTimeZone =
        String((row as any)?.recurring_class_professor_timezone ?? "").trim() ||
        ATENDIMENTO_PROFESSOR_TIME_ZONE;
      const recLeadTimeZone =
        resolveLeadTimeZoneFromRecord({
          lead: row as Record<string, unknown>,
          fallbackTimeZone:
            String((row as any)?.recurring_class_lead_timezone ?? (row as any)?.timezone ?? "").trim() ||
            recProfessorTimeZone,
        });
      const recurringDisplayFallback =
        recWeekdayOk && recTimeOk
          ? calculateDisplayRecurringOccurrence({
              weekday: recWeekdayRaw as "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun",
              professorTimeHHMM: recProfessorTime,
              professorTimeZone: recProfessorTimeZone,
              leadTimeZone: recLeadTimeZone,
              leadTimeHHMM: recLeadTime,
              fromDate: resolveRecurringOccurrenceSearchFromDate({
                firstClassAt:
                  String((row as any)?.recurring_class_first_class_at ?? "").trim() ||
                  String((row as any)?.recurring_class_created_at ?? row.created_at ?? "").trim() ||
                  null,
              }),
            })
          : null;

      let synthStudentNotif: string | null = null;
      let synthAttendantNotif: string | null = null;
      let synthAttendance: string | null = null;
      let synthAttendanceChecked: string | null = null;
      for (const ev of allHistoryEvents ?? []) {
        if (String((ev as any)?.lead_id ?? "") !== leadId) continue;
        const et = String((ev as any)?.event_type ?? "").trim().toLowerCase();
        const eca = String((ev as any)?.created_at ?? "").trim() || null;
        if (
          et === "experimental_class_student_start_notification_sent" &&
          !synthStudentNotif
        ) {
          synthStudentNotif = eca;
          continue;
        }
        if (
          et === "experimental_class_attendant_start_notification_sent" &&
          !synthAttendantNotif
        ) {
          synthAttendantNotif = eca;
          continue;
        }
        if (et === "experimental_class_attendance_confirmed" && !synthAttendance) {
          synthAttendance = "attended";
          synthAttendanceChecked = eca;
          continue;
        }
        if (et === "experimental_class_attendance_follow_up_required" && !synthAttendance) {
          synthAttendance = "no_show";
          synthAttendanceChecked = eca;
        }
      }

      const bookingWithFallback = existingBooking
        ? existingBooking
        : (!isCancelledLead && mergedStatus && (mergedProfessorDate || mergedProfessorTime))
          ? ({
              id: "",
              status: (hasRecWeekdayAny && recTimeOk) ? "booked" : "draft",
              lesson_link: null,
              student_start_notification_sent_at: synthStudentNotif,
              attendant_start_notification_sent_at: synthAttendantNotif,
              attendance_status: synthAttendance,
              attendance_checked_at: synthAttendanceChecked,
              professor_timezone: ATENDIMENTO_PROFESSOR_TIME_ZONE,
              lead_timezone: resolveLeadTimeZoneFromRecord({
                lead: row as Record<string, unknown>,
                fallbackTimeZone: String((row as any)?.timezone ?? "").trim() || null,
              }),
              professor_date: mergedProfessorDate,
              professor_time: mergedProfessorTime,
              professor_start_at: mergedProfessorStartAt,
              lead_date: mergedLeadDate,
              lead_time: mergedLeadTime,
              lead_start_at: mergedLeadStartAt,
              conversation_id: String((row as any)?.conversation_id ?? ""),
              created_at: String(row.updated_at ?? row.created_at ?? ""),
              source: (hasRecWeekdayAny && recTimeOk) ? "manual" : "draft",
              draft_stage: mergedStatus,
            } as any)
          : (hasRecWeekdayAny && recTimeOk)
            ? ({
                id: "",
                status: "booked",
                lesson_link: null,
                student_start_notification_sent_at: synthStudentNotif,
                attendant_start_notification_sent_at: synthAttendantNotif,
                attendance_status: synthAttendance,
                attendance_checked_at: synthAttendanceChecked,
                professor_timezone: String(recurringDisplayFallback?.professorTimeZone ?? recProfessorTimeZone).trim(),
                lead_timezone: String(recurringDisplayFallback?.leadTimeZone ?? recLeadTimeZone).trim(),
                professor_date: String(recurringDisplayFallback?.professorDate ?? datePlusNDaysIso(3)).trim(),
                professor_time: String(recurringDisplayFallback?.professorTime ?? recProfessorTime).trim(),
                professor_start_at: String(recurringDisplayFallback?.professorStartAt ?? "").trim(),
                lead_date: String(recurringDisplayFallback?.leadDate ?? datePlusNDaysIso(3)).trim(),
                lead_time: String(recurringDisplayFallback?.leadTime ?? recLeadTime).trim(),
                lead_start_at: String(recurringDisplayFallback?.leadStartAt ?? "").trim(),
                conversation_id: String((row as any)?.conversation_id ?? ""),
                created_at: String(row.updated_at ?? row.created_at ?? ""),
                source: "manual",
                draft_stage: "",
              } as any)
            : null;

      const futureExpBooking = futureExperimentalBookingByLeadId.get(leadId) ?? null;
      const latestPastExpBooking = latestBookingByLeadId.get(leadId) ?? null;

      let latestPastClassMeta: { date: string; time: string; startAtMs: number } | null = null;
      if (recWeekdayOk && recTimeOk) {
        try {
          const recOcc = calculatePastRecurringOccurrences({
            weekday: recWeekdayRaw as any,
            professorTimeHHMM: recProfessorTime,
            professorTimeZone: recProfessorTimeZone,
            leadTimeZone: recLeadTimeZone,
            leadTimeHHMM: recLeadTime,
            fromDate: String((row as any)?.recurring_class_created_at ?? row.created_at ?? "").trim(),
          });
          const lastRec = recOcc[0] ?? null;
          const recMs = lastRec ? Number(lastRec.professorStartAt ?? 0) : 0;
          const expMs = latestPastExpBooking
            ? parseStartAtMs(latestPastExpBooking.professor_start_at || latestPastExpBooking.lead_start_at)
            : 0;
          if (recMs > 0 && recMs >= expMs && lastRec) {
            latestPastClassMeta = {
              date: String(lastRec.professorDate ?? ""),
              time: String(lastRec.professorTime ?? ""),
              startAtMs: recMs,
            };
          } else if (expMs > 0 && latestPastExpBooking) {
            latestPastClassMeta = {
              date: String(latestPastExpBooking.professor_date ?? latestPastExpBooking.lead_date ?? ""),
              time: String(latestPastExpBooking.professor_time ?? latestPastExpBooking.lead_time ?? ""),
              startAtMs: expMs,
            };
          }
        } catch {
          const expMs = latestPastExpBooking
            ? parseStartAtMs(latestPastExpBooking.professor_start_at || latestPastExpBooking.lead_start_at)
            : 0;
          if (expMs > 0 && latestPastExpBooking) {
            latestPastClassMeta = {
              date: String(latestPastExpBooking.professor_date ?? latestPastExpBooking.lead_date ?? ""),
              time: String(latestPastExpBooking.professor_time ?? latestPastExpBooking.lead_time ?? ""),
              startAtMs: expMs,
            };
          }
        }
      } else if (latestPastExpBooking) {
        const expMs = parseStartAtMs(latestPastExpBooking.professor_start_at || latestPastExpBooking.lead_start_at);
        if (expMs > 0) {
          latestPastClassMeta = {
            date: String(latestPastExpBooking.professor_date ?? latestPastExpBooking.lead_date ?? ""),
            time: String(latestPastExpBooking.professor_time ?? latestPastExpBooking.lead_time ?? ""),
            startAtMs: expMs,
          };
        }
      }

      const PAYMENT_RANK_META: Record<string, number> = {
        contrato_coletando_dados: 4, contrato_aguardando_aceite: 6, contrato_assinado: 8,
        pagamento_pendente_confirmacao: 20, pagamento_nao_realizado: 30,
        pendente_confirmacao: 20, nao_realizado: 30, confirmado: 40, matriculado: 50,
        coletando_dados: 4, aguardando_aceite: 6, assinado: 8,
      };
      const rowPaymentStatus = String((row as any)?.payment_status ?? "").trim().toLowerCase();
      const rowFunnelStage = String((row as any)?.funnel_stage ?? "").trim().toLowerCase();
      const rowLeadStatus = String((row as any)?.status ?? "").trim().toLowerCase();
      const rowConfirmedAt = String((row as any)?.payment_confirmed_at ?? "").trim() || null;
      const rowRejectedAt = String((row as any)?.payment_rejected_at ?? "").trim() || null;
      const histMeta = paymentMetaByLeadId.get(leadId) ?? null;
      const recurringAutoConversionMeta = recurringAutoConversionByLeadId.get(leadId) ?? null;
      const recurringGroupPairIdRaw = String((row as any)?.recurring_class_group_pair_id ?? "").trim();
      const recurringGroupStatusRaw = String((row as any)?.recurring_class_group_status ?? "")
        .trim()
        .toLowerCase();
      const hasActiveRecurringGroupAssignment = Boolean(
        recurringGroupPairIdRaw &&
          recurringGroupStatusRaw &&
          recurringGroupStatusRaw !== "removed",
      );
      const assignedAtMs = Date.parse(String(recurringAutoConversionMeta?.assignedAt ?? "").trim());
      const removedAtMs = Date.parse(String(recurringAutoConversionMeta?.removedAt ?? "").trim());
      const shouldSuppressRemovedRecurringAutoConversion = Boolean(
        !hasActiveRecurringGroupAssignment &&
          recurringAutoConversionMeta &&
          (
            recurringAutoConversionMeta.autoReverted ||
            (recurringAutoConversionMeta.autoConverted &&
              Number.isFinite(assignedAtMs) &&
              Number.isFinite(removedAtMs) &&
              removedAtMs >= assignedAtMs)
          ),
      );
      const rowRank =
        (PAYMENT_RANK_META[rowPaymentStatus] ?? 0) +
        (PAYMENT_RANK_META[rowFunnelStage] ?? 0) +
        (PAYMENT_RANK_META[rowLeadStatus] ?? 0);
      const histRank = histMeta?.payment_status
        ? (PAYMENT_RANK_META[histMeta.payment_status] ?? 0) +
          (PAYMENT_RANK_META[String(histMeta.funnel_stage ?? "").toLowerCase()] ?? 0) +
          (PAYMENT_RANK_META[String(histMeta.status ?? "").toLowerCase()] ?? 0)
        : 0;
      const useHistoryFallback = !!(
        histMeta &&
        (rowRank < histRank || (!rowPaymentStatus && histMeta.payment_status))
      );
      const finalPaymentStatus = shouldSuppressRemovedRecurringAutoConversion
        ? null
        : useHistoryFallback
        ? histMeta!.payment_status
        : rowPaymentStatus || null;
      const finalFunnelStage = shouldSuppressRemovedRecurringAutoConversion
        ? null
        : useHistoryFallback && histMeta!.funnel_stage
        ? histMeta!.funnel_stage
        : rowFunnelStage || null;
      const finalLeadStatus = shouldSuppressRemovedRecurringAutoConversion
        ? null
        : useHistoryFallback && histMeta!.status
        ? histMeta!.status
        : rowLeadStatus || null;
      const finalConfirmedAt = shouldSuppressRemovedRecurringAutoConversion
        ? null
        : rowConfirmedAt || (useHistoryFallback ? histMeta!.payment_confirmed_at : null);
      const finalRejectedAt = shouldSuppressRemovedRecurringAutoConversion
        ? null
        : rowRejectedAt || (useHistoryFallback ? histMeta!.payment_rejected_at : null);

      const CONTRACT_RANK_META: Record<string, number> = {
        coletando_dados: 5, aguardando_aceite: 10, assinado: 20,
        contrato_coletando_dados: 5, contrato_aguardando_aceite: 10, contrato_assinado: 20,
      };
      const rowContractStatus = String((row as any)?.contract_status ?? "").trim().toLowerCase();
      const rowContractSignedAt = String((row as any)?.contract_signed_at ?? "").trim() || null;
      const rowContractPdf = String((row as any)?.contract_pdf_url ?? "").trim() || null;
      const rowContractFunnel = String((row as any)?.funnel_stage ?? "").trim().toLowerCase();
      const rowContractLeadStatus = String((row as any)?.status ?? "").trim().toLowerCase();
      const histContract = contractMetaByLeadId.get(leadId) ?? null;
      const rowContractRank =
        (CONTRACT_RANK_META[rowContractStatus] ?? 0) +
        (CONTRACT_RANK_META[rowContractFunnel] ?? 0) +
        (CONTRACT_RANK_META[rowContractLeadStatus] ?? 0);
      const histContractRank = histContract?.contract_status
        ? (CONTRACT_RANK_META[String(histContract.contract_status).toLowerCase()] ?? 0) +
          (CONTRACT_RANK_META[String(histContract.funnel_stage ?? "").toLowerCase()] ?? 0) +
          (CONTRACT_RANK_META[String(histContract.status ?? "").toLowerCase()] ?? 0)
        : 0;
      const useContractHistoryFallback = !!(
        histContract &&
        (rowContractRank < histContractRank || (!rowContractStatus && histContract.contract_status))
      );
      const finalContractStatus = shouldSuppressRemovedRecurringAutoConversion
        ? null
        : useContractHistoryFallback
        ? histContract!.contract_status
        : rowContractStatus || null;
      const finalContractSignedAt = shouldSuppressRemovedRecurringAutoConversion
        ? null
        : rowContractSignedAt || (useContractHistoryFallback ? histContract!.contract_signed_at : null);
      const finalContractPdfUrl = shouldSuppressRemovedRecurringAutoConversion
        ? null
        : rowContractPdf || (useContractHistoryFallback ? histContract!.contract_pdf_url : null);
      const finalContractFunnel = shouldSuppressRemovedRecurringAutoConversion
        ? null
        : useContractHistoryFallback && histContract!.funnel_stage
          ? histContract!.funnel_stage
          : rowFunnelStage || String((row as any)?.funnel_stage ?? "") || null;
      const finalContractLeadStatus = shouldSuppressRemovedRecurringAutoConversion
        ? null
        : useContractHistoryFallback && histContract!.status
          ? histContract!.status
          : rowLeadStatus || String((row as any)?.status ?? "") || null;

      const finalFunnel = finalFunnelStage || finalContractFunnel || null;
      const finalStatus = finalLeadStatus || finalContractLeadStatus || null;

      const suppressExperimental = shouldSuppressExperimentalDataForLead({
        ...row,
        payment_status: finalPaymentStatus,
        payment_confirmed_at: finalConfirmedAt,
        contract_status: shouldSuppressRemovedRecurringAutoConversion
          ? null
          : finalContractStatus || String((row as any)?.contract_status ?? "") || null,
        funnel_stage: shouldSuppressRemovedRecurringAutoConversion
          ? null
          : finalFunnel || String((row as any)?.funnel_stage ?? "") || null,
        status: shouldSuppressRemovedRecurringAutoConversion
          ? null
          : finalStatus || String((row as any)?.status ?? "") || null,
        enrollment_number:
          shouldSuppressRemovedRecurringAutoConversion
            ? null
            : String((row as any)?.enrollment_number ?? "").trim() ||
              enrollmentNumberByHistory.get(leadId) ||
              null,
      });

      return {
        ...row,
        payment_status: finalPaymentStatus,
        payment_confirmed_at: finalConfirmedAt,
        payment_rejected_at: finalRejectedAt,
        recurring_payment_status: shouldSuppressRemovedRecurringAutoConversion
          ? null
          : String((row as any)?.recurring_payment_status ?? "").trim() || null,
        recurring_payment_confirmed_at: shouldSuppressRemovedRecurringAutoConversion
          ? null
          : String((row as any)?.recurring_payment_confirmed_at ?? "").trim() || null,
        contract_status: shouldSuppressRemovedRecurringAutoConversion
          ? null
          : finalContractStatus || String((row as any)?.contract_status ?? "") || null,
        contract_signed_at: finalContractSignedAt,
        contract_pdf_url: shouldSuppressRemovedRecurringAutoConversion
          ? null
          : finalContractPdfUrl || String((row as any)?.contract_pdf_url ?? "") || null,
        funnel_stage: shouldSuppressRemovedRecurringAutoConversion
          ? null
          : finalFunnel || String((row as any)?.funnel_stage ?? "") || null,
        status: shouldSuppressRemovedRecurringAutoConversion
          ? null
          : finalStatus || String((row as any)?.status ?? "") || null,
        recurring_registration_step: shouldSuppressRemovedRecurringAutoConversion
          ? null
          : (row as any)?.recurring_registration_step ?? null,
        recurring_registration_password: shouldSuppressRemovedRecurringAutoConversion
          ? null
          : String((row as any)?.recurring_registration_password ?? "").trim() || null,
        signup_password_raw_temp: shouldSuppressRemovedRecurringAutoConversion
          ? null
          : String((row as any)?.signup_password_raw_temp ?? "").trim() || null,
        enrollment_number:
          shouldSuppressRemovedRecurringAutoConversion
            ? null
            : String((row as any)?.enrollment_number ?? "").trim() ||
              enrollmentNumberByHistory.get(leadId) ||
              null,
        experimental_class_professor_date: suppressExperimental ? null : mergedProfessorDate || null,
        experimental_class_lead_date: suppressExperimental ? null : mergedLeadDate || null,
        experimental_class_professor_time: suppressExperimental ? null : mergedProfessorTime || null,
        experimental_class_lead_time: suppressExperimental ? null : mergedLeadTime || null,
        experimental_class_professor_start_at: suppressExperimental ? null : mergedProfessorStartAt || null,
        experimental_class_lead_start_at: suppressExperimental ? null : mergedLeadStartAt || null,
        experimental_class_professor_name: suppressExperimental ? null : mergedExperimentalProfName || null,
        experimental_class_professor_phone: suppressExperimental ? null : mergedExperimentalProfPhone || null,
        recurring_class_professor_name: mergedRecurringProfName || null,
        recurring_class_professor_phone: mergedRecurringProfPhone || null,
        recurring_class_last_notified_occurrence_start_at:
          recurringNotificationMetaByLeadId.get(leadId)?.last_notified_occurrence_start_at ?? null,
        experimental_class_status: suppressExperimental ? null : mergedStatus || null,
        conversation: conversationsByLeadId.get(leadId) ?? null,
        experimental_class_booking: (() => {
          if (suppressExperimental) return null;
          if (!bookingWithFallback) return null;
          const base = bookingWithFallback as any;
          const resolvedStatus =
            String((existingBooking as any)?.status ?? base?.status ?? "").trim().toLowerCase() ||
            null;
          return {
            ...base,
            status: resolvedStatus,
            assigned_professor_name:
              mergedExperimentalProfName ||
              String(base?.assigned_professor_name ?? "").trim() ||
              null,
            assigned_professor_phone:
              mergedExperimentalProfPhone ||
              String(base?.assigned_professor_phone ?? "").trim() ||
              null,
          };
        })(),
        latest_experimental_class_booking:
          suppressExperimental || shouldHideCancelledExperimentalSchedule
            ? null
            : latestPastExpBooking,
        future_experimental_class_booking: suppressExperimental ? null : futureExpBooking,
        latest_past_class_meta: suppressExperimental ? null : latestPastClassMeta,
        latest_experimental_class_cancelled_at: cancelledAtByLeadId.get(leadId) ?? null,
        latest_experimental_class_event: latestClassEventByLeadId.get(leadId) ?? null,
        interessados_entered_at: new Date(interessadosTs).toISOString(),
        alunos_entered_at: new Date(alunosTs).toISOString(),
        agendamentos_entered_at: new Date(agendamentosTs).toISOString(),
        contratos_entered_at: new Date(contratosTs).toISOString(),
      };
    });

  const resolvedRecurringOccurrenceByLeadId = await resolveRecurringDisplayOccurrenceMap({
    admin,
    leads: rows as Array<Record<string, unknown>>,
    now: new Date(),
    lookAheadWeeks: 24,
  });

  rows = rows
    .map((row) => {
      const resolvedRecurringOccurrence =
        resolvedRecurringOccurrenceByLeadId.get(String((row as any)?.id ?? "").trim()) ?? null;
      return {
        ...row,
        recurring_class_next_professor_date: String(
          resolvedRecurringOccurrence?.professorDate ?? "",
        ).trim() || null,
        recurring_class_next_professor_time: String(
          resolvedRecurringOccurrence?.professorTime ?? "",
        ).trim() || null,
        recurring_class_next_professor_start_at: String(
          resolvedRecurringOccurrence?.professorStartAt ?? "",
        ).trim() || null,
        recurring_class_next_lead_date: String(
          resolvedRecurringOccurrence?.leadDate ?? "",
        ).trim() || null,
        recurring_class_next_lead_time: String(
          resolvedRecurringOccurrence?.leadTime ?? "",
        ).trim() || null,
        recurring_class_next_lead_start_at: String(
          resolvedRecurringOccurrence?.leadStartAt ?? "",
        ).trim() || null,
        recurring_class_next_weekday_label: String(
          resolvedRecurringOccurrence?.weekdayLabel ?? "",
        ).trim() || null,
        recurring_class_next_date: String(
          resolvedRecurringOccurrence?.leadDate ??
            resolvedRecurringOccurrence?.professorDate ??
            "",
        ).trim() || null,
      };
    })
    .filter((row) => {
    const name = String(row.full_name ?? "").toLowerCase();
    const phone = String(row.phone ?? "").toLowerCase();
    const cpf = String(row.cpf ?? "").toLowerCase();
    if (q && !name.includes(q) && !phone.includes(q) && !cpf.includes(q)) return false;
    if (status && String(row.status ?? "").toLowerCase() !== status) return false;
    if (stage && String(row.funnel_stage ?? "").toLowerCase() !== stage) return false;
    if (isZapiInternalBlocklistedPhone(String(row.phone ?? ""))) return false;
    return true;
    })
    .sort((left, right) => {
      const leftCreated = new Date(String(left.created_at ?? "")).getTime();
      const rightCreated = new Date(String(right.created_at ?? "")).getTime();
      const createdDiff = rightCreated - leftCreated;
      if (Number.isFinite(createdDiff) && createdDiff !== 0) return createdDiff;

      const leftUpdated = new Date(String(left.updated_at ?? "")).getTime();
      const rightUpdated = new Date(String(right.updated_at ?? "")).getTime();
      const updatedDiff = rightUpdated - leftUpdated;
      if (Number.isFinite(updatedDiff) && updatedDiff !== 0) return updatedDiff;

      const timeDiff = getLeadSortTime(right) - getLeadSortTime(left);
      if (timeDiff !== 0) return timeDiff;
      return 0;
    });

  return Response.json({ ok: true, leads: rows });
}
