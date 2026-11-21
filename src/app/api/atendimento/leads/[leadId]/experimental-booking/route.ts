import { z } from "zod";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { requireAtendimentoUser, appendHistoryEvent, sendAtendimentoWhatsAppText, maybeNotifyRegisteredAttendantAboutExperimentalClassScheduled, maybeSendExperimentalClassConfirmationToStudent } from "@/lib/atendimento/server";
import {
  EXPERIMENTAL_CLASS_REGISTERED_ATTENDANT_NOTIFICATION_PHONE,
  buildExperimentalClassRegisteredAttendantWhatsAppMessage,
  buildExperimentalClassStudentWhatsAppMessages,
  resolveExperimentalClassAssignedProfessorPhone,
  normalizarExperimentalProfessorParaAllowlist,
} from "@/lib/atendimento/experimentalClass";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function isUndefinedRelationError(err: unknown): boolean {
  const code = String((err as any)?.code ?? "").trim();
  if (code === "42P01") return true;
  const msg = String(err instanceof Error ? err.message : (err as any)?.message ?? "").toLowerCase();
  if (msg.includes("could not find the table")) return true;
  if (msg.includes("schema cache")) return true;
  if (msg.includes("relation") && msg.includes("does not exist")) return true;
  return false;
}

function isUndefinedColumnError(err: unknown): boolean {
  const code = String((err as any)?.code ?? "").trim();
  if (code === "42703") return true;
  if (code === "PGRST204") return true;
  const msg = String(err instanceof Error ? err.message : (err as any)?.message ?? "").toLowerCase();
  if (msg.includes("column") && msg.includes("does not exist")) return true;
  if (/could not find the '([^']+)' column/i.test(msg)) return true;
  if (/in the schema cache/i.test(msg) && /column/i.test(msg)) return true;
  return false;
}

const SUSPECT_MISSING_COLUMNS_BL = [
  "experimental_class_status",
  "experimental_class_lead_date",
  "experimental_class_lead_time",
  "experimental_class_professor_date",
  "experimental_class_professor_time",
  "experimental_class_lead_start_at",
  "experimental_class_professor_start_at",
] as const;

function extractUndefinedColumnName(raw: unknown): string | null {
  if (!raw) return null;
  const msg = String(raw).toLowerCase();
  const m1 = /column "([^"]+)" does not exist/.exec(msg);
  if (m1 && m1[1]) return m1[1];
  const m2 = /could not find the '([^']+)' column/.exec(msg);
  if (m2 && m2[1]) return m2[1];
  return null;
}

function stripUndefinedColumnFromPatch(patchObj: Record<string, unknown>, error: unknown): {
  next: Record<string, unknown> | null;
  stripped: string | null;
} {
  const col = extractUndefinedColumnName((error as any)?.message || String(error ?? ""));
  if (col && patchObj[col] !== undefined) {
    const next = { ...patchObj };
    delete next[col];
    return { next, stripped: col };
  }
  for (const sus of SUSPECT_MISSING_COLUMNS_BL) {
    if (patchObj[sus] !== undefined) {
      const next = { ...patchObj };
      delete next[sus];
      return { next, stripped: sus };
    }
  }
  return { next: null, stripped: null };
}

function safeIsoDate(date: string, time: string, timezone: string): string | null {
  const d = String(date ?? "").trim().slice(0, 10);
  const t = String(time ?? "").trim();
  if (!d || !/^\d{1,2}:\d{2}(:\d{2})?$/.test(t)) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  const tz = String(timezone ?? "UTC").trim() || "UTC";
  try {
    const ymd = d.split("-");
    const hhmmss = t.split(":");
    const hh = Number(hhmmss[0] ?? 0);
    const mm = Number(hhmmss[1] ?? 0);
    const ss = Number(hhmmss[2] ?? 0);
    if (!Number.isFinite(hh) || !Number.isFinite(mm) || !Number.isFinite(ss)) return null;
    const utcGuess = new Date(Date.UTC(
      Number(ymd[0] ?? 0),
      Number(ymd[1] ?? 1) - 1,
      Number(ymd[2] ?? 1),
      hh, mm, ss, 0,
    ));
    if (!Number.isFinite(utcGuess.getTime())) return null;
    if (tz === "UTC" || tz === "Etc/UTC") {
      return utcGuess.toISOString();
    }
    const haveIntl =
      typeof (globalThis as any).Intl !== "undefined" &&
      typeof (globalThis as any).Intl.DateTimeFormat === "function";
    if (!haveIntl) {
      return utcGuess.toISOString();
    }
    const fmt = new (globalThis as any).Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
    const parts = fmt.formatToParts(utcGuess);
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
    if (!y || !mo || !da || !hr || !mi) return null;
    const local = new Date(Date.UTC(
      Number(y), Number(mo) - 1, Number(da), Number(hr), Number(mi), Number(se ?? "00"), 0,
    ));
    if (!Number.isFinite(local.getTime())) return null;
    const offMs = local.getTime() - utcGuess.getTime();
    const targetMs = utcGuess.getTime() - offMs;
    const finalDate = new Date(targetMs);
    if (!Number.isFinite(finalDate.getTime())) return null;
    return finalDate.toISOString();
  } catch {
    return null;
  }
}

function normalizeExperimentalBookingStatusForPersistence(value: string | null | undefined) {
  const normalized = String(value ?? "").trim().toLowerCase();
  if (!normalized || normalized === "booked") return "scheduled";
  return normalized;
}

export async function POST(req: Request, { params }: { params: Promise<{ leadId: string }> }) {
  try {
    const leadIdRaw = (await params).leadId;
    const leadId = String(leadIdRaw ?? "").trim();
    if (!leadId) {
      return Response.json({ ok: false, error: "lead_missing" }, { status: 400 });
    }
    const auth = await requireAtendimentoUser();
    if (!auth?.ok) {
      return Response.json({ ok: false, error: "forbidden" }, { status: 403 });
    }

    const schema = z.object({
      status: z.string().trim().max(80).optional(),
      professor_date: z.string().trim().max(40).optional(),
      professor_time: z.string().trim().max(20).optional(),
      lead_date: z.string().trim().max(40).optional(),
      lead_time: z.string().trim().max(20).optional(),
      professor_timezone: z.string().trim().max(120).optional(),
      lead_timezone: z.string().trim().max(120).optional(),
      lesson_link: z.string().trim().max(500).nullable().optional(),
      attendance_status: z.string().trim().max(80).nullable().optional(),
    });

    const json = (await req.json().catch(() => null)) as unknown;
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      return Response.json({ ok: false, error: "invalid_payload" }, { status: 400 });
    }

    const safeStatus = normalizeExperimentalBookingStatusForPersistence(
      parsed.data.status ?? "scheduled",
    );
    const safeProfessorDate = String(parsed.data.professor_date ?? "").trim() || null;
    const safeProfessorTime = String(parsed.data.professor_time ?? "").trim() || null;
    const safeLeadDate = String(parsed.data.lead_date ?? "").trim() || null;
    const safeLeadTime = String(parsed.data.lead_time ?? "").trim() || null;
    const safeProfessorTz = String(parsed.data.professor_timezone ?? "America/Cuiaba").trim() || "America/Cuiaba";
    const safeLeadTz = String(parsed.data.lead_timezone ?? "America/Cuiaba").trim() || "America/Cuiaba";
    const lessonLinkRaw = parsed.data.lesson_link;
    const safeLessonLink =
      lessonLinkRaw === undefined
        ? undefined
        : lessonLinkRaw === null
          ? null
          : String(lessonLinkRaw).trim() || null;
    const attendanceRaw = parsed.data.attendance_status;
    const safeAttendance =
      attendanceRaw === undefined
        ? undefined
        : attendanceRaw === null
          ? null
          : String(attendanceRaw).trim() || null;

    const professorStartAt = safeProfessorDate && safeProfessorTime
      ? safeIsoDate(safeProfessorDate, safeProfessorTime, safeProfessorTz)
      : null;
    const leadStartAt = (safeLeadDate || safeProfessorDate) && (safeLeadTime || safeProfessorTime)
      ? safeIsoDate(safeLeadDate || safeProfessorDate || "", safeLeadTime || safeProfessorTime || "", safeLeadTz)
      : null;

    const admin = createSupabaseAdminClient();

    const { data: leadExists, error: leadErr } = await admin
      .from("atendimento_leads")
      .select("id, full_name, phone, assigned_user_email, city, state, country, timezone")
      .eq("id", leadId)
      .maybeSingle();

    if (leadErr) {
      return Response.json({ ok: false, error: leadErr.message }, { status: 500 });
    }
    if (!leadExists?.id) {
      return Response.json({ ok: false, error: "not_found" }, { status: 404 });
    }

    let leadConversationId: string | null = null;
    try {
      const convRes = await admin
        .from("atendimento_conversations")
        .select("id")
        .eq("lead_id", leadId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (!convRes.error && convRes.data?.id) {
        leadConversationId = String(convRes.data.id);
      }
    } catch {
    }

    const firstNameFromLead = (lead: { full_name?: string | null }) => {
      const clean = String(lead.full_name ?? "").trim().replace(/\s+/g, " ");
      if (!clean) return "";
      return clean.split(" ")[0] ?? "";
    };
    const firstName = firstNameFromLead(leadExists as { full_name?: string | null }) || "Aluno";

    let currentActive: any[] | null = null;
    try {
      const res = await admin
        .from("atendimento_experimental_class_bookings")
        .select("id, status")
        .eq("lead_id", leadId)
        .order("created_at", { ascending: false })
        .limit(20);
      if (res.error) {
        if (!isUndefinedRelationError(res.error)) {
          return Response.json({ ok: false, error: res.error.message }, { status: 500 });
        }
        currentActive = [];
      } else {
        currentActive = Array.isArray(res.data) ? res.data : [];
      }
    } catch (err) {
      if (!isUndefinedRelationError(err)) {
        return Response.json(
          { ok: false, error: err instanceof Error ? err.message : "db_error" },
          { status: 500 },
        );
      }
      currentActive = [];
    }

    const activeId =
      ((currentActive ?? [])
        .filter((r) => String(r.status ?? "").trim().toLowerCase() !== "cancelled")
        .sort((a, b) => {
          const at = new Date(String((a as any).created_at ?? "")).getTime();
          const bt = new Date(String((b as any).created_at ?? "")).getTime();
          return bt - at;
        })?.[0]?.id ?? null) as string | null;

    // ============================================================
    // REGRA NOVA: Auto-herdar PROFESSOR atribuído quando reagendar
    // uma aula que havia sido CANCELADA (ou quando o payload da
    // chamada não incluir explicitamente assigned_professor_name/phone).
    //
    // Cenário de bug original (user reportou 'missing_experimental_professor'
    // no disparar após reagendar cancelada):
    //   1) Aula cancelada no passado TEM assigned_professor no booking e
    //      flat experimental_class_professor_name/phone.
    //   2) 'activeId' ignora cancelados → cai no INSERT de um booking
    //      NOVO (insertOrUpdateData NÃO tem assigned_professor_*).
    //   3) Novo booking criado SEM assigned professor.
    //   4) Rota send-student-notification lê booking ASSIM → null.
    //
    // Fontes de fallback (em ORDEM):
    //   [1] Último booking CANCELADO do lead (mais recente), se tiver
    //       assigned_professor_name/phone preenchidos → preferimos esse
    //       pois foi o último atrib feito manualmente via dropdown.
    //   [2] Colunas flat do lead: experimental_class_professor_name e
    //       experimental_class_professor_phone (garantia redundante).
    //
    // Após criar/atualizar booking, também GRAVAMOS as colunas flat do
    // lead para garantir consistência futura.
    // ============================================================
    let fallbackProfName: string | null = null;
    let fallbackProfPhone: string | null = null;
    try {
      const { data: lastBookings } = await admin
        .from("atendimento_experimental_class_bookings")
        .select("id, status, assigned_professor_name, assigned_professor_phone, created_at")
        .eq("lead_id", leadId)
        .order("created_at", { ascending: false })
        .limit(20);
      const list = Array.isArray(lastBookings) ? lastBookings : [];
      const lastCancelledWithProf = list.find((b) => {
        const status = String((b as any)?.status ?? "").trim().toLowerCase();
        if (status !== "cancelled") return false;
        const name = String((b as any)?.assigned_professor_name ?? "").trim();
        const phone = String((b as any)?.assigned_professor_phone ?? "").trim();
        return Boolean(name) || Boolean(phone);
      });
      if (lastCancelledWithProf) {
        fallbackProfName = String((lastCancelledWithProf as any).assigned_professor_name ?? "").trim() || null;
        fallbackProfPhone = String((lastCancelledWithProf as any).assigned_professor_phone ?? "").trim() || null;
      }
    } catch {
      fallbackProfName = null;
      fallbackProfPhone = null;
    }
    if (!fallbackProfName && !fallbackProfPhone) {
      // Fallback 2: colunas flat do lead (se disponíveis)
      try {
        const { data: leadFlatProf } = await admin
          .from("atendimento_leads")
          .select("experimental_class_professor_name, experimental_class_professor_phone")
          .eq("id", leadId)
          .maybeSingle();
        if (leadFlatProf) {
          fallbackProfName = String((leadFlatProf as any).experimental_class_professor_name ?? "").trim() || null;
          fallbackProfPhone = String((leadFlatProf as any).experimental_class_professor_phone ?? "").trim() || null;
        }
      } catch {
        fallbackProfName = null;
        fallbackProfPhone = null;
      }
    }
    if (!fallbackProfName && !fallbackProfPhone) {
      // Fallback 3: ATENDIMENTO_HISTORY_EVENTS. Quando o cancelamento tem
      // action=deleted_and_unlinked o booking É APAGADO DA TABELA e o
      // fallback 1 não encontra nada. A única fonte restante é o histórico.
      // Busca o último evento experimental_class_cancelled que tenha
      // details.professor_name_before / details.professor_phone_before.
      try {
        const { data: lastCancelledEvents } = await admin
          .from("atendimento_history_events")
          .select("id,created_at,details")
          .eq("lead_id", leadId)
          .eq("event_type", "experimental_class_cancelled")
          .order("created_at", { ascending: false })
          .limit(5);
        if (Array.isArray(lastCancelledEvents) && lastCancelledEvents.length > 0) {
          for (const ev of lastCancelledEvents) {
            try {
              const d = (ev as any).details;
              if (!d || typeof d !== "object") continue;
              const nm = String(d.professor_name_before ?? "").trim();
              const ph = String(d.professor_phone_before ?? "").trim();
              if (nm || ph) {
                fallbackProfName = nm || null;
                fallbackProfPhone = ph || null;
                break;
              }
            } catch { continue; }
          }
        }
      } catch {
        fallbackProfName = null;
        fallbackProfPhone = null;
      }
    }

    // NORMALIZAÇÃO OBRIGATÓRIA: Converte fallbackProf para formato canônico
    // da EXPERIMENTAL_CLASS_PROFESSOR_ASSIGNMENT_ALLOWLIST. Isso resolve o
    // caso onde o booking cancelado tem phone com formatação diferente (ex:
    // "+556598079407" ou "Lucas Brum" com/sem acento) e o helper
    // resolveExperimentalClassAssignedProfessorPhone retornava null.
    try {
      const normalized = normalizarExperimentalProfessorParaAllowlist({
        name: fallbackProfName,
        phone: fallbackProfPhone,
      });
      if (normalized) {
        fallbackProfName = normalized.name;
        fallbackProfPhone = normalized.phone;
      }
    } catch {}

    if (activeId) {
      const { data: activeBookingState, error: stateErr } = await admin
        .from("atendimento_experimental_class_bookings")
        .select(
          "id, status, attendance_status, student_start_notification_sent_at, attendant_start_notification_sent_at, lead_start_at, professor_start_at, assigned_professor_name, assigned_professor_phone",
        )
        .eq("id", activeId)
        .maybeSingle();
      if (stateErr) throw stateErr;
      if (activeBookingState) {
        const attendanceRaw = String((activeBookingState as any).attendance_status ?? "").trim();
        let studentSent = Boolean(String((activeBookingState as any).student_start_notification_sent_at ?? "").trim());
        let attendantSent = Boolean(String((activeBookingState as any).attendant_start_notification_sent_at ?? "").trim());
        if (!studentSent || !attendantSent) {
          try {
            const { data: notificationHistory } = await admin
              .from("atendimento_history_events")
              .select("event_type, details, created_at")
              .eq("lead_id", leadId)
              .in("event_type", [
                "experimental_class_student_start_notification_sent",
                "experimental_class_attendant_start_notification_sent",
                "experimental_class_registered_attendant_start_notification_sent",
              ])
              .order("created_at", { ascending: false })
              .limit(20);

            const activeBookingId = String((activeBookingState as any).id ?? "").trim();
            const activeProfessorStartAt = String((activeBookingState as any).professor_start_at ?? "").trim();
            const activeLeadStartAt = String((activeBookingState as any).lead_start_at ?? "").trim();

            for (const event of notificationHistory ?? []) {
              const details =
                event && typeof event === "object" && "details" in event && event.details && typeof event.details === "object"
                  ? (event.details as Record<string, unknown>)
                  : {};
              const eventBookingId = String(details.booking_id ?? "").trim();
              const eventStartAt = String(details.start_at ?? "").trim();
              const sameBooking = activeBookingId && eventBookingId && eventBookingId === activeBookingId;
              const sameOccurrence =
                Boolean(eventStartAt) &&
                (eventStartAt === activeProfessorStartAt || eventStartAt === activeLeadStartAt);
              if (!sameBooking && !sameOccurrence) continue;

              const eventType = String(event.event_type ?? "").trim();
              if (eventType === "experimental_class_student_start_notification_sent") {
                studentSent = true;
              }
              if (
                eventType === "experimental_class_attendant_start_notification_sent" ||
                eventType === "experimental_class_registered_attendant_start_notification_sent"
              ) {
                attendantSent = true;
              }
              if (studentSent && attendantSent) break;
            }
          } catch {}
        }
        const hasAttendance = attendanceRaw === "attended" || attendanceRaw === "no_show";
        (globalThis as any).__experimentalBookingHadAnyNotificationBeforeEdit = studentSent || attendantSent;
        (globalThis as any).__experimentalBookingPreviousLeadStartAt = String((activeBookingState as any).lead_start_at ?? "").trim() || null;
        (globalThis as any).__experimentalBookingPreviousProfessorStartAt = String((activeBookingState as any).professor_start_at ?? "").trim() || null;
        const isLocked = hasAttendance;
        if (isLocked) {
          return Response.json(
            { ok: false, error: "A aula experimental não pode ser editada após comparecimento marcado." },
            { status: 409 },
          );
        }
        // Pega o professor do active booking (prioridade máxima pois é o agendamento "vivo")
        const activeName = String((activeBookingState as any).assigned_professor_name ?? "").trim() || null;
        const activePhone = String((activeBookingState as any).assigned_professor_phone ?? "").trim() || null;
        if ((activeName || activePhone) && !fallbackProfName && !fallbackProfPhone) {
          fallbackProfName = activeName;
          fallbackProfPhone = activePhone;
        }
      }
    }

    try {
      await admin
        .from("atendimento_experimental_class_bookings")
        .update({ status: "cancelled", updated_at: new Date().toISOString() })
        .eq("lead_id", leadId)
        .eq("status", "scheduled")
        .neq("id", activeId ?? "00000000-0000-0000-0000-000000000000");
    } catch {
    }

    const bookingHadAnyNotification = Boolean((globalThis as any).__experimentalBookingHadAnyNotificationBeforeEdit);
    const previousLeadStartAt = (globalThis as any).__experimentalBookingPreviousLeadStartAt ?? null;
    const previousProfessorStartAt = (globalThis as any).__experimentalBookingPreviousProfessorStartAt ?? null;
    try {
      delete (globalThis as any).__experimentalBookingHadAnyNotificationBeforeEdit;
      delete (globalThis as any).__experimentalBookingPreviousLeadStartAt;
      delete (globalThis as any).__experimentalBookingPreviousProfessorStartAt;
    } catch {
    }

    const insertOrUpdateData: Record<string, unknown> = {};
    insertOrUpdateData.lead_id = leadId;
    insertOrUpdateData.status = safeStatus;
    insertOrUpdateData.source = "manual";
    insertOrUpdateData.professor_date = safeProfessorDate;
    insertOrUpdateData.professor_time = safeProfessorTime;
    insertOrUpdateData.lead_date = safeLeadDate ?? safeProfessorDate;
    insertOrUpdateData.lead_time = safeLeadTime ?? safeProfessorTime;
    insertOrUpdateData.professor_timezone = safeProfessorTz;
    insertOrUpdateData.lead_timezone = safeLeadTz;
    insertOrUpdateData.professor_start_at = professorStartAt;
    insertOrUpdateData.lead_start_at = leadStartAt;
    insertOrUpdateData.updated_at = new Date().toISOString();
    if (leadConversationId) insertOrUpdateData.conversation_id = leadConversationId;
    if (safeLessonLink !== undefined) insertOrUpdateData.lesson_link = safeLessonLink;
    if (safeAttendance !== undefined) insertOrUpdateData.attendance_status = safeAttendance;

    // ============================================================
    // GRAVA FALLBACK assigned_professor no booking (resolves o bug de
    // missing_experimental_professor após reagendar cancelada):
    // Se o payload não mandou explicitamente assigned_professor_* (o
    // normal no reagendar por Reagendar), usamos o fallbackProfName
    // /Phone calculado acima (último cancelado ou flat do lead).
    // ============================================================
    if (fallbackProfName) insertOrUpdateData.assigned_professor_name = fallbackProfName;
    if (fallbackProfPhone) insertOrUpdateData.assigned_professor_phone = fallbackProfPhone;

    if (bookingHadAnyNotification) {
      insertOrUpdateData.student_start_notification_sent_at = null;
      insertOrUpdateData.attendant_start_notification_sent_at = null;
      insertOrUpdateData.registered_attendant_start_notification_sent_at = null;
      insertOrUpdateData.professor_start_notification_sent_at = null;
      insertOrUpdateData.student_start_notification_sent_via = null;
      insertOrUpdateData.attendant_start_notification_sent_via = null;
      insertOrUpdateData.registered_attendant_start_notification_sent_via = null;
      insertOrUpdateData.professor_start_notification_sent_via = null;
    }

    let bookingOut: Record<string, unknown> | null = null;

    const STRIP_UNDEFINED_COLUMN__SUSPECT_MISSING_COLS_BOOKINGS = [
      "status",
      "lead_id",
      "source",
      "professor_date",
      "professor_time",
      "lead_date",
      "lead_time",
      "professor_timezone",
      "lead_timezone",
      "professor_start_at",
      "lead_start_at",
      "lesson_link",
      "attendance_status",
      "assigned_professor_name",
      "assigned_professor_phone",
      "student_start_notification_sent_at",
      "attendant_start_notification_sent_at",
      "registered_attendant_start_notification_sent_at",
      "professor_start_notification_sent_at",
      "student_start_notification_sent_via",
      "attendant_start_notification_sent_via",
      "registered_attendant_start_notification_sent_via",
      "professor_start_notification_sent_via",
      "attendance_checked_at",
      "conversation_id",
      "updated_at",
      "created_at",
    ] as const;

    type BookingRun = { err: any | null; data: any | null };
    function stripUndefinedColumnFromBookingsPatch(
      patchObj: Record<string, unknown>,
      missingColName: string | null,
    ): Record<string, unknown> {
      const next = { ...patchObj };
      if (missingColName && next[missingColName] !== undefined) {
        delete next[missingColName];
        return next;
      }
      for (const sus of STRIP_UNDEFINED_COLUMN__SUSPECT_MISSING_COLS_BOOKINGS) {
        if (next[sus] !== undefined) {
          delete next[sus];
          return next;
        }
      }
      return next;
    }
    async function attemptBookingUpdate(
      updateData: Record<string, any>,
      active: string,
      lead: string,
    ): Promise<BookingRun> {
      try {
        const { data, error } = await admin
          .from("atendimento_experimental_class_bookings")
          .update(updateData)
          .eq("id", active)
          .eq("lead_id", lead)
          .select("*")
          .maybeSingle();
        return { err: error ?? null, data: data ?? null };
      } catch (e) {
        return { err: e, data: null };
      }
    }
    async function attemptBookingInsert(insertData: Record<string, any>): Promise<BookingRun> {
      try {
        const { data, error } = await admin
          .from("atendimento_experimental_class_bookings")
          .insert(insertData)
          .select("*")
          .maybeSingle();
        return { err: error ?? null, data: data ?? null };
      } catch (e) {
        return { err: e, data: null };
      }
    }
    function stripBookingsSelectUndefined(selectStr: string, columnName: string): string {
      const keys = selectStr.split(",").map((s) => s.trim()).filter(Boolean);
      const filtered = keys.filter((k) => k.toLowerCase() !== columnName.toLowerCase());
      return filtered.length > 0 ? filtered.join(", ") : "id, updated_at";
    }

    if (activeId) {
      try {
        let pendingPatch: Record<string, any> | null = { ...insertOrUpdateData };
        let run: BookingRun | null = null;
        let attempts = 0;
        while (pendingPatch && attempts < 10) {
          attempts += 1;
          run = await attemptBookingUpdate(pendingPatch, activeId, leadId);
          if (!run.err && run.data) {
            bookingOut = run.data as Record<string, unknown>;
            break;
          }
          if (!run.err && pendingPatch && Object.keys(pendingPatch).length === 0) {
            bookingOut = { id: activeId, ...insertOrUpdateData };
            break;
          }
          const errMsg = run?.err;
          const code = String((errMsg as any)?.code ?? "").trim();
          const isRelationMissing = code === "42P01" || isUndefinedRelationError(errMsg) || code === "23502";
          const isColMissing = code === "42703" || isUndefinedColumnError(errMsg);
          if (isColMissing || isRelationMissing) {
            const stripped = stripUndefinedColumnFromBookingsPatch(
              pendingPatch,
              extractUndefinedColumnName((errMsg as any)?.message || String(errMsg ?? "")),
            );
            if (Object.keys(stripped).length === Object.keys(pendingPatch).length) {
              break;
            }
            if (Object.keys(stripped).length === 0) {
              bookingOut = { id: activeId, ...insertOrUpdateData };
              break;
            }
            pendingPatch = stripped;
            continue;
          }
          break;
        }
        if (!bookingOut && run?.err) {
          if (isUndefinedRelationError(run.err)) {
            bookingOut = { id: "fallback", ...insertOrUpdateData };
          } else {
            return Response.json({ ok: false, error: (run.err as any)?.message ?? "Falha ao salvar agendamento." }, { status: 500 });
          }
        }
      } catch (err) {
        if (isUndefinedRelationError(err)) {
          bookingOut = { id: "fallback", ...insertOrUpdateData };
        } else if (isUndefinedColumnError(err)) {
          bookingOut = { id: activeId ?? "fallback", ...insertOrUpdateData };
        } else {
          throw err;
        }
      }
    } else {
      try {
        let pendingInsert: Record<string, any> | null = { ...insertOrUpdateData };
        let run: BookingRun | null = null;
        let attempts = 0;
        let insertFailed23505 = false;
        while (pendingInsert && attempts < 10) {
          attempts += 1;
          run = await attemptBookingInsert(pendingInsert);
          if (!run.err && run.data) {
            bookingOut = run.data as Record<string, unknown>;
            break;
          }
          if (!run.err && pendingInsert && Object.keys(pendingInsert).length === 0) {
            bookingOut = { id: "fallback", ...insertOrUpdateData };
            break;
          }
          const errMsg = run?.err;
          const code = String((errMsg as any)?.code ?? "").trim();
          const isRelationMissing = code === "42P01" || isUndefinedRelationError(errMsg) || code === "23502";
          const isColMissing = code === "42703" || isUndefinedColumnError(errMsg);
          if (code === "23505") {
            insertFailed23505 = true;
            break;
          }
          if (isColMissing || isRelationMissing) {
            const stripped = stripUndefinedColumnFromBookingsPatch(
              pendingInsert,
              extractUndefinedColumnName((errMsg as any)?.message || String(errMsg ?? "")),
            );
            if (Object.keys(stripped).length === Object.keys(pendingInsert).length) {
              break;
            }
            if (Object.keys(stripped).length === 0) {
              bookingOut = { id: "fallback", ...insertOrUpdateData };
              break;
            }
            pendingInsert = stripped;
            continue;
          }
          break;
        }
        if (!bookingOut && insertFailed23505) {
          const originalError = run?.err ?? null;
          let firstId: string | null = null;
          try {
            const res = await admin
              .from("atendimento_experimental_class_bookings")
              .select("id, status")
              .eq("lead_id", leadId)
              .order("created_at", { ascending: false })
              .limit(1);
            if (!res.error) {
              firstId = ((Array.isArray(res.data) ? res.data : []) as any[])?.[0]?.id ?? null;
            } else if (!isUndefinedRelationError(res.error)) {
              return Response.json({ ok: false, error: res.error.message }, { status: 500 });
            }
          } catch (err2) {
            if (!isUndefinedRelationError(err2)) throw err2;
          }
          if (firstId) {
            let pendingUpd: Record<string, any> | null = { ...insertOrUpdateData };
            let runUpd: BookingRun | null = null;
            let attemptsUpd = 0;
            while (pendingUpd && attemptsUpd < 10) {
              attemptsUpd += 1;
              runUpd = await attemptBookingUpdate(pendingUpd, firstId, leadId);
              if (!runUpd.err && runUpd.data) {
                bookingOut = runUpd.data as Record<string, unknown>;
                break;
              }
              if (!runUpd.err && pendingUpd && Object.keys(pendingUpd).length === 0) {
                bookingOut = { id: firstId, ...insertOrUpdateData };
                break;
              }
              const errMsgUpd = runUpd?.err;
              const codeUpd = String((errMsgUpd as any)?.code ?? "").trim();
              const isRelationMissingUpd = codeUpd === "42P01" || isUndefinedRelationError(errMsgUpd) || codeUpd === "23502";
              const isColMissingUpd = codeUpd === "42703" || isUndefinedColumnError(errMsgUpd);
              if (isColMissingUpd || isRelationMissingUpd) {
                const stripped = stripUndefinedColumnFromBookingsPatch(
                  pendingUpd,
                  extractUndefinedColumnName((errMsgUpd as any)?.message || String(errMsgUpd ?? "")),
                );
                if (Object.keys(stripped).length === Object.keys(pendingUpd).length) {
                  break;
                }
                if (Object.keys(stripped).length === 0) {
                  bookingOut = { id: firstId, ...insertOrUpdateData };
                  break;
                }
                pendingUpd = stripped;
                continue;
              }
              break;
            }
            if (!bookingOut && runUpd?.err) {
              if (isUndefinedRelationError(runUpd.err) || isUndefinedColumnError(runUpd.err)) {
                bookingOut = { id: firstId, ...insertOrUpdateData };
              } else {
                return Response.json({ ok: false, error: (runUpd.err as any)?.message ?? "Falha ao salvar agendamento." }, { status: 500 });
              }
            }
          } else if (originalError) {
            if (isUndefinedRelationError(originalError)) {
              bookingOut = { id: "fallback", ...insertOrUpdateData };
            } else {
              return Response.json({ ok: false, error: (originalError as any)?.message ?? "Falha ao salvar agendamento." }, { status: 500 });
            }
          }
        } else if (!bookingOut && run?.err) {
          if (isUndefinedRelationError(run.err)) {
            bookingOut = { id: "fallback", ...insertOrUpdateData };
          } else if (isUndefinedColumnError(run.err)) {
            bookingOut = { id: "fallback", ...insertOrUpdateData };
          } else {
            return Response.json({ ok: false, error: (run.err as any)?.message ?? "Falha ao salvar agendamento." }, { status: 500 });
          }
        }
      } catch (err) {
        if (isUndefinedRelationError(err)) {
          bookingOut = { id: "fallback", ...insertOrUpdateData };
        } else if (isUndefinedColumnError(err)) {
          bookingOut = { id: "fallback", ...insertOrUpdateData };
        } else {
          throw err;
        }
      }
    }

    let leadUpdate: { funnel_stage?: string | null; experimental_class_status?: string | null; updated_at?: string; experimental_class_lead_date?: string | null; experimental_class_lead_time?: string | null; experimental_class_professor_date?: string | null; experimental_class_professor_time?: string | null; experimental_class_lead_start_at?: string | null; experimental_class_professor_start_at?: string | null; experimental_class_booking_id?: string | null; experimental_class_link?: string | null; experimental_class_professor_name?: string | null; experimental_class_professor_phone?: string | null; experimental_class_student_notification_sent_at?: string | null; experimental_class_attendant_notification_sent_at?: string | null; experimental_class_registered_attendant_notification_sent_at?: string | null } | null = null;
    {
      const bookingIdStr = bookingOut?.id != null ? String(bookingOut.id) : null;
      // Decide qual prof gravar no flat do lead:
      //   · Se user enviou algum (payload não vazio no endpoint atual) — futuramente.
      //   · Agora: usa o fallbackProfName/Phone (último cancelado ou booking
      //     ativo ou flat anterior).
      const effectiveProfNameSave =
        fallbackProfName && fallbackProfName.trim() ? fallbackProfName.trim() : null;
      const effectiveProfPhoneSave =
        fallbackProfPhone && fallbackProfPhone.trim() ? fallbackProfPhone.trim() : null;
      const fullUpdateData: Record<string, any> = {
        funnel_stage: "aula_experimental_agendada",
        experimental_class_status: safeStatus,
        experimental_class_booking_id: bookingIdStr,
        experimental_class_lead_date: safeLeadDate,
        experimental_class_lead_time: safeLeadTime,
        experimental_class_professor_date: safeProfessorDate,
        experimental_class_professor_time: safeProfessorTime,
        experimental_class_lead_start_at: leadStartAt,
        experimental_class_professor_start_at: professorStartAt,
        ...(safeLessonLink ? { experimental_class_link: safeLessonLink } : {}),
        ...(effectiveProfNameSave ? { experimental_class_professor_name: effectiveProfNameSave } : {}),
        ...(effectiveProfPhoneSave ? { experimental_class_professor_phone: effectiveProfPhoneSave } : {}),
        updated_at: new Date().toISOString(),
      };
      if (bookingHadAnyNotification) {
        fullUpdateData.experimental_class_student_notification_sent_at = null;
        fullUpdateData.experimental_class_attendant_notification_sent_at = null;
        fullUpdateData.experimental_class_registered_attendant_notification_sent_at = null;
      }
      const selectFull = "id, funnel_stage, experimental_class_status, experimental_class_booking_id, experimental_class_link, experimental_class_professor_name, experimental_class_professor_phone, updated_at, experimental_class_lead_date, experimental_class_lead_time, experimental_class_professor_date, experimental_class_professor_time, experimental_class_lead_start_at, experimental_class_professor_start_at" + (bookingHadAnyNotification ? ", experimental_class_student_notification_sent_at, experimental_class_attendant_notification_sent_at, experimental_class_registered_attendant_notification_sent_at" : "");
      const fallback = () => ({
        funnel_stage: "aula_experimental_agendada",
        experimental_class_status: safeStatus,
        experimental_class_booking_id: bookingIdStr,
        experimental_class_link: safeLessonLink || null,
        ...(effectiveProfNameSave ? { experimental_class_professor_name: effectiveProfNameSave } : {}),
        ...(effectiveProfPhoneSave ? { experimental_class_professor_phone: effectiveProfPhoneSave } : {}),
        updated_at: new Date().toISOString(),
        experimental_class_lead_date: safeLeadDate,
        experimental_class_lead_time: safeLeadTime,
        experimental_class_professor_date: safeProfessorDate,
        experimental_class_professor_time: safeProfessorTime,
        experimental_class_lead_start_at: leadStartAt,
        experimental_class_professor_start_at: professorStartAt,
        ...(bookingHadAnyNotification ? {
          experimental_class_student_notification_sent_at: null,
          experimental_class_attendant_notification_sent_at: null,
          experimental_class_registered_attendant_notification_sent_at: null,
        } : {}),
      });
      type LeadRun = { err: any | null; data: any | null };
      async function attempt(updateData: Record<string, any>, select: string): Promise<LeadRun> {
        try {
          const { data, error } = await admin
            .from("atendimento_leads")
            .update(updateData)
            .eq("id", leadId)
            .select(select)
            .maybeSingle();
          return { err: error ?? null, data: data ?? null };
        } catch (e) {
          return { err: e, data: null };
        }
      }
      function runOkToLeadUpdate(leadRow: any) {
        const base: Record<string, any> = {
          funnel_stage: String((leadRow as any).funnel_stage ?? "aula_experimental_agendada").trim() || null,
          experimental_class_status: String((leadRow as any).experimental_class_status ?? safeStatus).trim() || null,
          experimental_class_booking_id: String((leadRow as any).experimental_class_booking_id ?? bookingIdStr ?? "").trim() || bookingIdStr,
          experimental_class_link: String((leadRow as any).experimental_class_link ?? safeLessonLink ?? "").trim() || safeLessonLink || null,
          ...(effectiveProfNameSave ? { experimental_class_professor_name: effectiveProfNameSave } : (leadRow as any)?.experimental_class_professor_name !== undefined ? { experimental_class_professor_name: String((leadRow as any).experimental_class_professor_name ?? "").trim() || null } : {}),
          ...(effectiveProfPhoneSave ? { experimental_class_professor_phone: effectiveProfPhoneSave } : (leadRow as any)?.experimental_class_professor_phone !== undefined ? { experimental_class_professor_phone: String((leadRow as any).experimental_class_professor_phone ?? "").trim() || null } : {}),
          updated_at: String((leadRow as any).updated_at ?? new Date().toISOString()),
          experimental_class_lead_date: String((leadRow as any).experimental_class_lead_date ?? safeLeadDate ?? "").trim() || safeLeadDate,
          experimental_class_lead_time: String((leadRow as any).experimental_class_lead_time ?? safeLeadTime ?? "").trim() || safeLeadTime,
          experimental_class_professor_date: String((leadRow as any).experimental_class_professor_date ?? safeProfessorDate ?? "").trim() || safeProfessorDate,
          experimental_class_professor_time: String((leadRow as any).experimental_class_professor_time ?? safeProfessorTime ?? "").trim() || safeProfessorTime,
          experimental_class_lead_start_at: String((leadRow as any).experimental_class_lead_start_at ?? leadStartAt ?? "").trim() || leadStartAt,
          experimental_class_professor_start_at: String((leadRow as any).experimental_class_professor_start_at ?? professorStartAt ?? "").trim() || professorStartAt,
        };
        if (bookingHadAnyNotification) {
          base.experimental_class_student_notification_sent_at = null;
          base.experimental_class_attendant_notification_sent_at = null;
          base.experimental_class_registered_attendant_notification_sent_at = null;
        }
        return base;
      }
      function stripColumnFromSelect(selectStr: string, columnName: string): string {
        const keys = selectStr.split(",").map((s) => s.trim()).filter(Boolean);
        const filtered = keys.filter((k) => k.toLowerCase() !== columnName.toLowerCase());
        return filtered.length > 0 ? filtered.join(", ") : "id, updated_at";
      }
      let pendingUpdate: Record<string, any> | null = fullUpdateData;
      let pendingSelect: string = selectFull;
      let run: LeadRun | null = null;
      let attempts = 0;
      let okAppliedEmpty = false;
      while (pendingUpdate && attempts < 10) {
        attempts += 1;
        run = await attempt(pendingUpdate, pendingSelect);
        if (!run.err && run.data) {
          leadUpdate = runOkToLeadUpdate(run.data);
          break;
        }
        const errMsg = run?.err;
        const code = String((errMsg as any)?.code ?? "").trim();
        const is42703 = code === "42703" || isUndefinedColumnError(errMsg);
        const is42P01 = code === "42P01" || isUndefinedRelationError(errMsg) || code === "23502";
        if (is42703 || is42P01) {
          const stripped = stripUndefinedColumnFromPatch(pendingUpdate, errMsg);
          if (stripped.next) {
            if (Object.keys(stripped.next).length === 0) {
              okAppliedEmpty = true;
              break;
            }
            pendingUpdate = stripped.next;
            if (stripped.stripped) {
              pendingSelect = stripColumnFromSelect(pendingSelect, stripped.stripped);
            }
            continue;
          }
        }
        break;
      }
      if (okAppliedEmpty) {
        leadUpdate = fallback();
      }
      if (!leadUpdate) {
        try {
          const { data: fb } = await (admin
            .from("atendimento_leads")
            .select("id, updated_at, funnel_stage, experimental_class_professor_name, experimental_class_professor_phone")
            .eq("id", leadId)
            .maybeSingle()) as any;
          const fbProfName = String((fb as any)?.experimental_class_professor_name ?? "").trim() || null;
          const fbProfPhone = String((fb as any)?.experimental_class_professor_phone ?? "").trim() || null;
          leadUpdate = {
            funnel_stage: String((fb as any)?.funnel_stage ?? "aula_experimental_agendada").trim() || null,
            experimental_class_status: safeStatus,
            updated_at: String((fb as any)?.updated_at ?? new Date().toISOString()),
            experimental_class_lead_date: safeLeadDate,
            experimental_class_lead_time: safeLeadTime,
            experimental_class_professor_date: safeProfessorDate,
            experimental_class_professor_time: safeProfessorTime,
            experimental_class_lead_start_at: leadStartAt,
            experimental_class_professor_start_at: professorStartAt,
            experimental_class_professor_name: effectiveProfNameSave ?? fbProfName,
            experimental_class_professor_phone: effectiveProfPhoneSave ?? fbProfPhone,
            ...(bookingHadAnyNotification ? {
              experimental_class_student_notification_sent_at: null,
              experimental_class_attendant_notification_sent_at: null,
              experimental_class_registered_attendant_notification_sent_at: null,
            } : {}),
          };
        } catch {
          leadUpdate = fallback();
        }
      }
    }

    const confirmLeadSelect = [
      "id",
      "updated_at",
      "funnel_stage",
      "experimental_class_status",
      "experimental_class_booking_id",
      "experimental_class_link",
      "experimental_class_professor_name",
      "experimental_class_professor_phone",
      "experimental_class_lead_date",
      "experimental_class_lead_time",
      "experimental_class_professor_date",
      "experimental_class_professor_time",
      "experimental_class_lead_start_at",
      "experimental_class_professor_start_at",
    ].join(", ");
    const { data: confirmedLeadRow, error: confirmedLeadErr } = await admin
      .from("atendimento_leads")
      .select(confirmLeadSelect)
      .eq("id", leadId)
      .maybeSingle();
    if (confirmedLeadErr) {
      return Response.json(
        { ok: false, error: confirmedLeadErr.message || "Falha ao confirmar agendamento experimental." },
        { status: 500 },
      );
    }

    let confirmedBookingRow: Record<string, unknown> | null = null;
    try {
      const { data, error } = await admin
        .from("atendimento_experimental_class_bookings")
        .select("*")
        .eq("lead_id", leadId)
        .in("status", ["scheduled", "booked", "attended", "no_show", "completed"])
        .order("updated_at", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) {
        if (!isUndefinedRelationError(error) && !isUndefinedColumnError(error)) {
          return Response.json(
            { ok: false, error: error.message || "Falha ao confirmar booking experimental." },
            { status: 500 },
          );
        }
      } else if (data) {
        confirmedBookingRow = data as Record<string, unknown>;
      }
    } catch (err) {
      if (!isUndefinedRelationError(err) && !isUndefinedColumnError(err)) {
        return Response.json(
          { ok: false, error: err instanceof Error ? err.message : "Falha ao confirmar booking experimental." },
          { status: 500 },
        );
      }
    }

    const confirmedLeadStatus = String((confirmedLeadRow as any)?.experimental_class_status ?? "").trim().toLowerCase();
    const confirmedLeadProfessorDate = String((confirmedLeadRow as any)?.experimental_class_professor_date ?? "").trim();
    const confirmedLeadProfessorTime = String((confirmedLeadRow as any)?.experimental_class_professor_time ?? "").trim();
    const confirmedLeadLeadDate = String((confirmedLeadRow as any)?.experimental_class_lead_date ?? "").trim();
    const confirmedLeadLeadTime = String((confirmedLeadRow as any)?.experimental_class_lead_time ?? "").trim();
    const leadMatchesRequestedSchedule =
      confirmedLeadStatus === safeStatus &&
      confirmedLeadProfessorDate === String(safeProfessorDate ?? "").trim() &&
      confirmedLeadProfessorTime === String(safeProfessorTime ?? "").trim() &&
      confirmedLeadLeadDate === String((safeLeadDate ?? safeProfessorDate) ?? "").trim() &&
      confirmedLeadLeadTime === String((safeLeadTime ?? safeProfessorTime) ?? "").trim();
    const confirmedBookingStatus = String((confirmedBookingRow as any)?.status ?? "").trim().toLowerCase();
    const bookingMatchesRequestedSchedule =
      ["scheduled", "booked", "attended", "no_show", "completed"].includes(confirmedBookingStatus) &&
      String((confirmedBookingRow as any)?.professor_date ?? "").trim() === String(safeProfessorDate ?? "").trim() &&
      String((confirmedBookingRow as any)?.professor_time ?? "").trim() === String(safeProfessorTime ?? "").trim();
    if (!leadMatchesRequestedSchedule && !bookingMatchesRequestedSchedule) {
      return Response.json(
        {
          ok: false,
          error: "experimental_booking_not_persisted",
          details: {
            requested: {
              status: safeStatus,
              professor_date: safeProfessorDate,
              professor_time: safeProfessorTime,
              lead_date: safeLeadDate ?? safeProfessorDate,
              lead_time: safeLeadTime ?? safeProfessorTime,
            },
            confirmed_lead: confirmedLeadRow,
            confirmed_booking: confirmedBookingRow,
          },
        },
        { status: 500 },
      );
    }

    if (confirmedLeadRow) {
      leadUpdate = {
        funnel_stage: String((confirmedLeadRow as any)?.funnel_stage ?? "aula_experimental_agendada").trim() || null,
        experimental_class_status: confirmedLeadStatus || safeStatus,
        experimental_class_booking_id:
          String((confirmedLeadRow as any)?.experimental_class_booking_id ?? "").trim() ||
          String((confirmedBookingRow as any)?.id ?? "").trim() ||
          null,
        experimental_class_link:
          String((confirmedLeadRow as any)?.experimental_class_link ?? "").trim() || safeLessonLink || null,
        experimental_class_professor_name:
          String((confirmedLeadRow as any)?.experimental_class_professor_name ?? "").trim() || null,
        experimental_class_professor_phone:
          String((confirmedLeadRow as any)?.experimental_class_professor_phone ?? "").trim() || null,
        updated_at: String((confirmedLeadRow as any)?.updated_at ?? new Date().toISOString()),
        experimental_class_lead_date: confirmedLeadLeadDate || null,
        experimental_class_lead_time: confirmedLeadLeadTime || null,
        experimental_class_professor_date: confirmedLeadProfessorDate || null,
        experimental_class_professor_time: confirmedLeadProfessorTime || null,
        experimental_class_lead_start_at:
          String((confirmedLeadRow as any)?.experimental_class_lead_start_at ?? "").trim() || leadStartAt,
        experimental_class_professor_start_at:
          String((confirmedLeadRow as any)?.experimental_class_professor_start_at ?? "").trim() || professorStartAt,
        ...(bookingHadAnyNotification
          ? {
              experimental_class_student_notification_sent_at: null,
              experimental_class_attendant_notification_sent_at: null,
              experimental_class_registered_attendant_notification_sent_at: null,
            }
          : {}),
      };
    }

    if (confirmedBookingRow) {
      bookingOut = confirmedBookingRow;
    } else if (!bookingOut) {
      bookingOut = {
        id:
          String((confirmedLeadRow as any)?.experimental_class_booking_id ?? "").trim() ||
          "lead-flat-confirmed",
        status: confirmedLeadStatus || safeStatus,
        professor_date: confirmedLeadProfessorDate || safeProfessorDate,
        professor_time: confirmedLeadProfessorTime || safeProfessorTime,
        lead_date: confirmedLeadLeadDate || safeLeadDate || safeProfessorDate,
        lead_time: confirmedLeadLeadTime || safeLeadTime || safeProfessorTime,
        professor_start_at:
          String((confirmedLeadRow as any)?.experimental_class_professor_start_at ?? "").trim() || professorStartAt,
        lead_start_at:
          String((confirmedLeadRow as any)?.experimental_class_lead_start_at ?? "").trim() || leadStartAt,
        assigned_professor_name:
          String((confirmedLeadRow as any)?.experimental_class_professor_name ?? "").trim() || null,
        assigned_professor_phone:
          String((confirmedLeadRow as any)?.experimental_class_professor_phone ?? "").trim() || null,
        lesson_link: String((confirmedLeadRow as any)?.experimental_class_link ?? "").trim() || safeLessonLink || null,
        source: "lead_flat_confirmed",
      };
    }

    try {
      await admin.from("atendimento_history_events").insert({
        lead_id: leadId,
        event_type: "experimental_class_scheduled",
        assigned_user_email: "atendimento.usa.music@gmail.com",
        details: {
          booking_id: bookingOut?.id ? String(bookingOut.id) : null,
          status: safeStatus,
          professor_date: safeProfessorDate,
          professor_time: safeProfessorTime,
          professor_timezone: safeProfessorTz,
          lead_date: safeLeadDate,
          lead_time: safeLeadTime,
          lead_timezone: safeLeadTz,
          professor_start_at: professorStartAt,
          lead_start_at: leadStartAt,
          lesson_link: safeLessonLink,
          source: "painel_atendimento_edit_experimental",
        },
      });
    } catch {
      // ignore
    }

    if (bookingHadAnyNotification) {
      try {
        await admin.from("atendimento_history_events").insert({
          lead_id: leadId,
          event_type: "experimental_class_rescheduled_after_notification",
          assigned_user_email: "atendimento.usa.music@gmail.com",
          details: {
            booking_id: bookingOut?.id ? String(bookingOut.id) : null,
            previous_lead_start_at: previousLeadStartAt,
            previous_professor_start_at: previousProfessorStartAt,
            new_lead_start_at: leadStartAt,
            new_professor_start_at: professorStartAt,
            notifications_reset: true,
            source: "painel_atendimento_reagendamento_pos_disparo",
          },
        });
      } catch {
        // ignore
      }
    }

    void maybeNotifyRegisteredAttendantAboutExperimentalClassScheduled({
      leadId,
      leadName: String((leadExists as any)?.full_name ?? "").trim() || null,
      conversationId: null,
    });
    void maybeSendExperimentalClassConfirmationToStudent({
      leadId,
      leadName: String((leadExists as any)?.full_name ?? "").trim() || null,
      conversationId: null,
    });

    try {
      await admin.from("atendimento_history_events").insert({
        lead_id: leadId,
        event_type: "experimental_class_edited_by_attendant",
        assigned_user_email: "atendimento.usa.music@gmail.com",
        details: {
          booking_id: bookingOut?.id ? String(bookingOut.id) : null,
          status: safeStatus,
          professor_date: safeProfessorDate,
          professor_time: safeProfessorTime,
          lesson_link: safeLessonLink,
          source: "painel_atendimento_edit_experimental",
        },
      });
    } catch {
      // ignore
    }

    const assignedBookingResolved =
      resolveExperimentalClassAssignedProfessorPhone({
        bookingAssignedPhone: String((bookingOut as any)?.assigned_professor_phone ?? "").trim(),
        bookingAssignedName: String((bookingOut as any)?.assigned_professor_name ?? "").trim(),
        flatAssignedPhone: String((leadExists as any)?.experimental_class_professor_phone ?? "").trim(),
        flatAssignedName: String((leadExists as any)?.experimental_class_professor_name ?? "").trim(),
      });

    return Response.json({
      ok: true,
      booking: bookingOut,
      lead_update: leadUpdate,
    });
  } catch (error) {
    return Response.json(
      { ok: false, error: error instanceof Error ? error.message : "internal_error" },
      { status: 500 },
    );
  }
}
