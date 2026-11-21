import crypto from "node:crypto";
import { buildStudentAuthPassword } from "@/lib/auth/studentPassword";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { ATENDIMENTO_DAILY_SUMMARY_PHONE, ATENDIMENTO_EMAIL, ATENDIMENTO_PROFESSOR_TIME_ZONE, ATENDIMENTO_PUBLIC_LINK_SLUG, ATENDIMENTO_STAGE_ORDER, ATENDIMENTO_STATUS_ORDER, BOT_DEDICATED_EXCLUSIVE_PHONE_SUFFIXES_10, isDedicatedExclusiveBotPhone, isOwnerPersonalPrivatePhone } from "@/lib/atendimento/constants";
import {
  ATENDIMENTO_FILES_BUCKET,
  ATENDIMENTO_ALLOWED_UPLOAD_MIME_TYPES,
  buildAtendimentoStoragePath,
  getAtendimentoMediaTypeFromMimeType,
} from "@/lib/atendimento/files";
import { initialBotMessages } from "@/lib/atendimento/bot";
import {
  buildContractData,
  buildContractHtml,
  buildContractPdfBytes,
  buildContractFileName,
  formatLocalizedDateSigned,
} from "@/lib/atendimento/contract";
import {
  buildExperimentalClassAttendantStartReminderWhatsAppMessage,
  buildExperimentalClassRegisteredAttendantStartReminderWhatsAppMessage,
  buildExperimentalClassRegisteredAttendantWhatsAppMessage,
  buildExperimentalClassStudentLessonReadyWhatsAppMessage,
  buildExperimentalClassStudentWhatsAppMessages,
  buildRecurringClassAttendantStartReminderWhatsAppMessage,
  buildRecurringClassPostEnrollmentRegisteredAttendantNotification,
  buildRecurringClassStudentLessonReadyWhatsAppMessage,
  buildRecurringPaymentConfirmedStudentWelcomeMessage,
  buildRecurringPaymentPendingConfirmationAttendantNotification,
  calculateDisplayRecurringOccurrence,
  calculateNextRecurringOccurrence,
  calculateCurrentOrNextRecurringOccurrence,
  EXPERIMENTAL_CLASS_ATTENDANT_NOTIFICATION_PHONE,
  EXPERIMENTAL_CLASS_DURATION_MINUTES,
  EXPERIMENTAL_CLASS_REGISTERED_ATTENDANT_NOTIFICATION_PHONE,
  EXPERIMENTAL_CLASS_ATTENDANT_START_REMINDER_MINUTES,
  EXPERIMENTAL_CLASS_DEFAULT_STUDENT_DASHBOARD_LINK,
  getExperimentalClassInternalStaffPhoneNumbers,
  RECURRING_CLASS_ATTENDANT_START_REMINDER_MINUTES,
  RECURRING_WEEKDAY_LABELS_PT_BR,
  resolveRecurringDisplayAnchorIso,
  resolveRecurringOccurrenceSearchFromDate,
  resolveExperimentalClassAssignedProfessorPhone,
  resolveRecurringClassAssignedProfessorPhone,
  type RecurringOccupiedInterval,
  type RecurringWeekdayKey,
} from "@/lib/atendimento/experimentalClass";
import {
  normalizeExperimentalGroupClassSettings,
  resolveExperimentalGroupPairIdForClass,
} from "@/lib/atendimento/experimentalGroupClass";
import { buildAtendimentoPublicUrl, isAtendimentoEmail, makeConversationSessionSlug, summarizePreview } from "@/lib/atendimento/utils";
import { isAtendimentoOnlyAccessScope, normalizeAccessScope } from "@/lib/auth/access";
import { resolveLeadTimeZoneFromRecord, zonedDateTimeToUtcIso } from "@/lib/timezone";

const ATENDIMENTO_DAILY_SUMMARY_TIME_ZONE = "America/Cuiaba";
const ATENDIMENTO_DAILY_SUMMARY_LINK = "https://www.autobot.business/app/atendimento";
const ATENDIMENTO_DAILY_SUMMARY_TRIGGER_HOUR = 20;
export const ATENDIMENTO_PRESENCE_SESSION_TTL_MS = 45_000;
const EXPERIMENTAL_GROUP_CLASS_SETTINGS_KEY = "experimental_group_classes_settings";

function buildDeterministicInitialBotMessageId(conversationId: string, contentText: string) {
  const hash = crypto
    .createHash("sha256")
    .update(`initial-bot:${String(conversationId).trim()}:${String(contentText).trim()}`)
    .digest("hex")
    .slice(0, 32)
    .split("");

  hash[12] = "5";
  hash[16] = ["8", "9", "a", "b"][parseInt(hash[16] ?? "0", 16) % 4] ?? "8";
  return `${hash.slice(0, 8).join("")}-${hash.slice(8, 12).join("")}-${hash.slice(12, 16).join("")}-${hash.slice(16, 20).join("")}-${hash.slice(20, 32).join("")}`;
}

function normalizePhone(phone: string) {
  const raw = String(phone ?? "").trim();
  const digits = raw.replace(/\D/g, "");
  if (!digits) return "";
  if (raw.startsWith("+")) return digits;
  if (digits.startsWith("55")) return digits;
  if (digits.startsWith("1") && digits.length === 11) return digits;
  if (digits.length === 11) return `55${digits}`;
  return digits;
}

function isValidWhatsAppUserPhone(digitsOnly: string): boolean {
  const d = String(digitsOnly ?? "").replace(/\D/g, "");
  if (!d) return false;
  if (!/^\d+$/.test(d)) return false;
  if (/^0+$/.test(d)) return false;
  if (d.length < 10) return false;
  // ======= GUARD ISOLADO NUMERO ESTRANHO 246342211350770 =======
  // MAXIMO MUNDIAL WHATSAPP: 14 digitos (ISO E.164 max 15, porem nosso pais BR=13, US=11,
  // paises grandes como IN=13, ID=14. Nunca aceitamos 15 que vira ID SUSPEITO / Message ID / Group ID).
  if (d.length > 14) return false;
  if (d.startsWith("0")) return false;
  if (d.startsWith("550")) return false;
  if (/^(\d)\1{9,}$/.test(d)) return false;
  if (/^123456789/.test(d)) return false;
  if (/^987654321/.test(d)) return false;
  // FIM GUARD ISOLADO ====================================================

  if (d.startsWith("55")) {
    if (d.length !== 12 && d.length !== 13) return false;
    const rest = d.slice(2);
    if (/^0+/.test(rest)) return false;
    const ddd = Number(rest.slice(0, 2));
    if (!Number.isFinite(ddd) || ddd < 11 || ddd > 99) return false;
    return true;
  }
  if (d.startsWith("1")) {
    if (d.length !== 11) return false;
    const npa = d.slice(1, 4);
    if (!/^[2-9]\d{2}$/.test(npa)) return false;
    return true;
  }
  // Internacional (nao BR, nao US):
  // Maximo 12 digitos (ex: UK=12, ES=11, DE=12, FR=11, IT=11, AR=12, etc)
  if (d.length > 12) return false;
  const firstDigit = Number(d[0]);
  if (!Number.isFinite(firstDigit) || firstDigit < 2) return false;
  // Lista country calling codes validos (primeiros 1 a 3 digitos)
  // https://en.wikipedia.org/wiki/List_of_country_calling_codes
  const validCountryCallingCodes = new Set([
    "2", "3", "4", "5", "6", "7", "8", "9", // fallback (qualquer 1 digito 2-9)
  ]);
  if (!validCountryCallingCodes.has(d[0])) return false;
  // Rejeita explicitamente codigos suspeitos (geralmente +246 Diego Garcia / BIOT nao tem WhatsApp comercial)
  // e qualquer outro que sabemos que nao fazem parte do fluxo do SaaS.
  if (d.startsWith("246")) return false;
  if (d.startsWith("247")) return false;
  if (d.startsWith("248")) return false;
  if (d.startsWith("269")) return false;
  if (d.startsWith("268")) return false;
  if (d.startsWith("264")) return false;
  if (d.startsWith("500")) return false;
  if (d.startsWith("599")) return false;
  if (d.startsWith("672")) return false;
  if (d.startsWith("683")) return false;
  if (d.startsWith("690")) return false;
  if (d.startsWith("881")) return false;
  if (d.startsWith("882")) return false;
  if (d.startsWith("883")) return false;
  return true;
}

function normalizePhoneDigitsOnly(value: string | null | undefined): string {
  return String(value ?? "").replace(/\D/g, "");
}

function areBrazilianPhonesEquivalent(aRaw: string | null | undefined, bRaw: string | null | undefined): boolean {
  const a = normalizePhoneDigitsOnly(aRaw);
  const b = normalizePhoneDigitsOnly(bRaw);
  if (!a || !b) return false;
  if (a === b) return true;

  function toComparableBr(digits: string): string | null {
    if (!digits) return null;
    if (digits.length <= 11 && digits.length >= 10) {
      return digits.replace(/^9(\d{10})$/, "$1").replace(/^9(\d{9})$/, "$1");
    }
    if (digits.length === 12 && digits.startsWith("55")) {
      const local = digits.slice(2);
      return local.replace(/^9(\d{10})$/, "$1").replace(/^9(\d{9})$/, "$1");
    }
    if (digits.length === 13 && digits.startsWith("55")) {
      const local = digits.slice(2);
      return local.replace(/^9(\d{10})$/, "$1").replace(/^9(\d{9})$/, "$1");
    }
    return digits.replace(/^9/, "");
  }

  const aComp = toComparableBr(a);
  const bComp = toComparableBr(b);
  if (!aComp || !bComp) return false;
  if (aComp === bComp) return true;

  const aStripped55 = aComp.startsWith("55") ? aComp.slice(2) : aComp;
  const bStripped55 = bComp.startsWith("55") ? bComp.slice(2) : bComp;
  if (aStripped55 === bStripped55) return true;

  const aNo9 = aStripped55.length === 11 && aStripped55.startsWith("9") ? aStripped55.slice(1) : aStripped55;
  const bNo9 = bStripped55.length === 11 && bStripped55.startsWith("9") ? bStripped55.slice(1) : bStripped55;
  if (aNo9 === bNo9) return true;

  return false;
}

async function loadAllInstancePhoneBlocklist(): Promise<Set<string>> {
  const cacheKey = "__autobot_whatsapp_instance_blocklist_cache";
  const globalAny = globalThis as any;
  const now = Date.now();
  if (globalAny[cacheKey] && globalAny[cacheKey].value && (now - globalAny[cacheKey].updatedAtMs) < 30_000) {
    return globalAny[cacheKey].value as Set<string>;
  }
  try {
    const admin = createSupabaseAdminClient();
    const { data } = await admin.from("whatsapp_instances").select("phone").limit(50);
    const set = new Set<string>();
    for (const row of data ?? []) {
      const p = normalizePhoneDigitsOnly(String((row as any)?.phone ?? ""));
      if (p) set.add(p);
    }
    const envPhones = [
      process.env.ZAPI_INSTANCE_PHONE,
      process.env.ZAPI_INSTANCE_PHONE_FALLBACK,
      process.env.ATENDIMENTO_WHATSAPP_PHONE,
      process.env.WHATSAPP_INSTANCE_PHONE,
      "556581175345",
    ];
    for (const p of envPhones) {
      const norm = normalizePhoneDigitsOnly(p);
      if (norm) set.add(norm);
    }
    globalAny[cacheKey] = { value: set, updatedAtMs: now };
    return set;
  } catch (_e) {
    return new Set();
  }
}

function destinationIsInstancePhone(destination: string | null | undefined, blocklistDigitsOnly: Iterable<string> | null, selfPhoneDigitsOnly: string | null | undefined): boolean {
  const dest = normalizePhoneDigitsOnly(destination);
  if (!dest) return false;
  if (selfPhoneDigitsOnly && areBrazilianPhonesEquivalent(dest, selfPhoneDigitsOnly)) return true;
  if (blocklistDigitsOnly) {
    for (const instancePhone of blocklistDigitsOnly) {
      if (!instancePhone) continue;
      if (areBrazilianPhonesEquivalent(dest, instancePhone)) return true;
    }
  }
  return false;
}

function phoneMatches(stored: string | null | undefined, search: string): boolean {
  const s = normalizePhoneDigitsOnly(stored);
  if (!s) return false;
  return s === search;
}

function getLeadFirstName(name: string | null | undefined) {
  const parts = String(name ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  return parts[0] ?? "Aluno";
}

function getLeadFullName(name: string | null | undefined) {
  const clean = String(name ?? "").trim().replace(/\s+/g, " ");
  return clean || getLeadFirstName(name);
}

function localDateInTimeZone(value: Date | string | number, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(value));
  const map = Object.fromEntries(parts.filter((part) => part.type !== "literal").map((part) => [part.type, part.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

function addDaysToLocalDate(localDate: string, days: number) {
  const [year, month, day] = localDate.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  date.setUTCDate(date.getUTCDate() + days);
  const nextYear = date.getUTCFullYear();
  const nextMonth = String(date.getUTCMonth() + 1).padStart(2, "0");
  const nextDay = String(date.getUTCDate()).padStart(2, "0");
  return `${nextYear}-${nextMonth}-${nextDay}`;
}

function localTimePartsInTimeZone(value: Date | string | number, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date(value));
  const map = Object.fromEntries(parts.filter((part) => part.type !== "literal").map((part) => [part.type, part.value]));
  return {
    hour: Number(map.hour ?? 0),
    minute: Number(map.minute ?? 0),
  };
}

function buildAtendimentoDailySummaryMessage(leadsCount: number) {
  return `Resumo diário de interessados – AutoBot

Hoje entraram ${leadsCount} novos interessados na fila de atendimento.`;
}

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

export function detectLenientYesNo(rawText: string | null | undefined): {
  result: "yes" | "no" | "ambiguous";
  yesScore: number;
  noScore: number;
} {
  const text = String(rawText ?? "").trim();
  if (!text) return { result: "ambiguous", yesScore: 0, noScore: 0 };
  const normalized = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

  let yesScore = 0;
  let noScore = 0;

  const stripEmojisPunctuation = normalized
    .replace(/[\u{1F000}-\u{1FFFF}]/gu, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

  const tokens = stripEmojisPunctuation.split(/\s+/).filter(Boolean);

  for (const tok of tokens) {
    if (tok === "sim" || tok === "s") yesScore += 100;
    else if (/^ss+$/.test(tok)) yesScore += 90;
    else if (/^claro$|^claramente$|^certamente$|^exato$|^exatamente$|^comcerteza$|^isso$|^isto$/.test(tok))
      yesScore += 55;
    else if (/^concordo$|^concordar$|^confirmo$|^confirmar$|^confirmada$|^confirmado$|^confirmou$/.test(tok))
      yesScore += 55;
    else if (/^ok$|^okay$|^oke$|^okey$|^beleza$|^blz$|^show$|^perfeito$|^top$|^boa$|^bom$|^positivo$/.test(tok))
      yesScore += 40;
    // NOTE: "pode", "quero", "continuar", "seguir", "avancar", "desejo" NAO sao
    // tokens SIM isolados (evita enviesar "pode cancelar" como SIM).
    // Eles so contam em frases compostas (ver regexes abaixo, ex: "sim quero continuar").

    if (tok === "nao" || tok === "n") noScore += 100;
    else if (/^no+$/.test(tok) && tok.length <= 5) noScore += 95;
    else if (/^nah+$/.test(tok)) noScore += 80;
    else if (/^negativo$|^naoquero$|^nao_quero$|^cancelar$|^cancela$|^cancelado$|^cancelada$/.test(tok))
      noScore += 90;
    else if (
      /^recuso$|^recusar$|^recusa$|^rejeito$|^rejeitar$|^rejeita$|^desistir$|^desisto$|^parar$|^parou$/.test(tok)
    )
      noScore += 90;
    else if (/^acho$|^talvez$|^provavelmentenao$|^provavelmente_nao$/.test(tok))
      noScore += 45;
    // Obrigado/a sozinho nao eh NÃO (evita enviesar "sim, obrigado").
    // Mas NÃO pesa em NÃO se aparecer JUNTO (ver regexes de frase).
  }

  if (/claro que sim|com certeza sim|pode sim|sim pode|sim quero|sim quero continuar|sim continuar|sim confirmo|confirmo sim|quero sim|desejo sim|concordo sim|ok sim|beleza sim|vamos sim|claro sim/.test(stripEmojisPunctuation)) {
    yesScore += 180;
  }
  if (/sim.{0,8}(quero|pode|seguir|avancar|continuar|confirmar|concordo|beleza|perfeito)/.test(stripEmojisPunctuation)) {
    yesScore += 100;
  }
  if (/(quero|vamos|desejo|prefiro|queria).{0,10}sim/.test(stripEmojisPunctuation)) yesScore += 90;

  if (/acho que nao|talvez nao|melhor nao|pode cancelar|cancela por favor|cancelar por favor|nao quero|nao desejo|nao obrigado|nao obrigada|nao quero continuar|nao continuar|nao confirmo|nao concordo|nao pode|nao,.{0,10}nao/.test(stripEmojisPunctuation)) {
    noScore += 180;
  }
  if (/nao.{0,10}(quero|desejo|gosto|pode|queremos|desejamos|confirmo|concordo|continuar|avancar|seguir|matricular|matricula)/.test(stripEmojisPunctuation)) {
    noScore += 100;
  }
  if (/(cancelar|cancela|cancelado|cancelada|parar|desisto|recuso|rejeito).{0,25}(por favor|pf|obrigado|obrigada|valeu|tchau|ate logo|abraço|abracos)?$/.test(stripEmojisPunctuation)) {
    noScore += 110;
  }
  if (/(obrigado|obrigada|valeu|agradecido).{0,25}$/.test(stripEmojisPunctuation)) {
    // Frase curta termina com obrigado e nao possui token SIM → peso leve NÃO (tipo "nao, obrigado" ou so "obrigado" apos nao perguntado)
    if (yesScore < 100) {
      noScore += 25;
    }
  }

  if (/^nao\b/.test(normalized) && /\bsim\b/.test(normalized) && noScore > 0 && yesScore > 0) {
    noScore += 20;
  } else if (/\bsim\b/.test(normalized) && /\bnao\b/.test(normalized) && yesScore > 0 && noScore > 0) {
    yesScore += 20;
  }

  // THRESHOLDS MENOS RIGIDOS (ajuste isolated):
  // Antes: min 60 pts + diferenca >= 40
  // Agora: min 50 pts + diferenca >= 25 (aceita frases mais naturais sem ambiguous)
  if (yesScore >= 50 && yesScore - noScore >= 25) return { result: "yes", yesScore, noScore };
  if (noScore >= 50 && noScore - yesScore >= 25) return { result: "no", yesScore, noScore };

  const simpleYes = /(^|[^a-z])sim([^a-z]|$)/.test(stripEmojisPunctuation);
  const simpleNo = /(^|[^a-z])nao([^a-z]|$)/.test(stripEmojisPunctuation);
  if (simpleYes && !simpleNo) return { result: "yes", yesScore: yesScore + 100, noScore };
  if (simpleNo && !simpleYes) return { result: "no", yesScore, noScore: noScore + 100 };

  return { result: "ambiguous", yesScore, noScore };
}

function isExperimentalClassBookingsNotificationSentColumnsUnavailable(error: unknown) {
  const code = String((error as any)?.code ?? "").trim();
  const message = String((error as any)?.message ?? "");
  return (
    code === "42703" ||
    code === "PGRST204" ||
    code === "PGRST205" ||
    code === "42P01" ||
    /column .*(student_start_notification_sent_at|attendant_start_notification_sent_at|attendance_status|attendance_checked_at).* does not exist/i.test(
      message,
    ) ||
    /could not find the '(student_start_notification_sent_at|attendant_start_notification_sent_at|attendance_status|attendance_checked_at)' column of 'atendimento_experimental_class_bookings' in the schema cache/i.test(
      message,
    )
  );
}

function isExperimentalGroupClassAttendanceColumnsUnavailable(error: unknown) {
  const code = String((error as any)?.code ?? "").trim();
  const message = String((error as any)?.message ?? "");
  return (
    code === "42703" ||
    code === "PGRST204" ||
    code === "PGRST205" ||
    code === "42P01" ||
    /column .*(attendance_status|attendance_checked_at).* does not exist/i.test(message) ||
    /could not find the '(attendance_status|attendance_checked_at)' column of 'atendimento_experimental_group_classes' in the schema cache/i.test(
      message,
    )
  );
}

async function countAtendimentoDailyExperimentalClassBookings(params: {
  rangeStartIso: string;
  rangeEndIso: string;
}) {
  const admin = createSupabaseAdminClient();
  const { data, error } = await admin
    .from("atendimento_leads")
    .select("id")
    .gte("created_at", params.rangeStartIso)
    .lt("created_at", params.rangeEndIso);

  if (error) {
    const code = String((error as any)?.code ?? "").trim();
    const message = String((error as any)?.message ?? "");
    if (
      code === "42P01" ||
      /relation .*atendimento_leads.* does not exist/i.test(message)
    ) {
      return 0;
    }
    throw new Error(error.message || "Falha ao contar novos interessados do dia para o resumo diario.");
  }

  const uniqueIds = new Set<string>();
  for (const row of (data ?? []) as any[]) {
    const id = String(row?.id ?? "").trim();
    if (id) uniqueIds.add(id);
  }
  return uniqueIds.size;
}

/** @deprecated Notificacao offline de nova mensagem DESATIVADA por pedido do usuario (nao enviar mais). Funcao mantida apenas para compilacao, retorna string vazia. */
export function buildAtendimentoConversationPublicUrl(_publicSlug: string) {
  return ``;
}

/** @deprecated Notificacao offline de nova mensagem DESATIVADA por pedido do usuario (nao enviar mais). Funcao mantida apenas para compilacao, retorna string vazia. */
export function buildOfflineAttendantNotificationMessage(_params: {
  leadName?: string | null;
  publicSlug: string;
}) {
  return ``;
}

function buildAuthorizedZapiWebhookUrl(baseUrl: string) {
  const webhookUrl = new URL(`${baseUrl}/api/webhooks/zapi`);
  const secret = String(process.env.ZAPI_WEBHOOK_SECRET ?? "").trim();
  if (secret) {
    webhookUrl.searchParams.set("secret", secret);
  }
  return webhookUrl.toString();
}

async function sendZapiText(params: {
  instance_id: string;
  token: string;
  client_token?: string | null;
  phone: string;
  message: string;
  self_instance_phone_digits_only?: string | null;
}) {
  const normalizedPhone = normalizePhone(params.phone);

  const internalNotificationPhones = new Set(
    getExperimentalClassInternalStaffPhoneNumbers().map((value) =>
      normalizePhoneDigitsOnly(value),
    ),
  );
  const destDigits = normalizePhoneDigitsOnly(normalizedPhone);
  const isInternalNotificationPhone = destDigits && internalNotificationPhones.has(destDigits);

  let bypassAllowedPhoneDigitsSet: Set<string> | null = null;
  try {
    const admin = createSupabaseAdminClient();
    const bypassRaw = await admin
      .from("atendimento_leads")
      .select("phone")
      .not("phone", "is", null)
      .limit(5000);
    if (!bypassRaw.error && Array.isArray(bypassRaw.data)) {
      bypassAllowedPhoneDigitsSet = new Set<string>();
      for (const r of bypassRaw.data as any[]) {
        const d = normalizePhoneDigitsOnly(String((r as any)?.phone ?? ""));
        if (d) bypassAllowedPhoneDigitsSet.add(d);
      }
    }
  } catch (_e) {
    bypassAllowedPhoneDigitsSet = null;
  }
  const destIsRegisteredLead =
    destDigits && Boolean(bypassAllowedPhoneDigitsSet) && bypassAllowedPhoneDigitsSet!.has(destDigits);

  const { self_instance_phone_digits_only: selfPhoneOpt } = params;
  if (!isInternalNotificationPhone && !destIsRegisteredLead && destinationIsInstancePhone(normalizedPhone, null, selfPhoneOpt ?? null)) {
    return {
      ok: false,
      skipped: true,
      reason: "self_instance_phone_refused_to_prevent_infinite_loop_at_low_level_sendZapiText",
      phone: normalizePhoneDigitsOnly(normalizedPhone),
    } as any;
  }

  if (!isInternalNotificationPhone && !destIsRegisteredLead) {
    const runtimeBlocklist = await loadAllInstancePhoneBlocklist();
    if (destinationIsInstancePhone(normalizedPhone, runtimeBlocklist, selfPhoneOpt ?? null)) {
      return {
        ok: false,
        skipped: true,
        reason: "self_instance_phone_refused_blocklist_matched_whatsapp_instances",
        phone: normalizePhoneDigitsOnly(normalizedPhone),
      } as any;
    }
  }

  const body = JSON.stringify({ phone: normalizedPhone, message: params.message });
  const baseUrl = `https://api.z-api.io/instances/${encodeURIComponent(params.instance_id)}`;
  const urlWithTokenInPath = `${baseUrl}/token/${encodeURIComponent(params.token)}/send-text`;
  const urlWithHeader = `${baseUrl}/send-text`;

  const trySend = async (url: string, includeHeaderToken: boolean) => {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(includeHeaderToken && params.client_token ? { "Client-Token": params.client_token } : {}),
      },
      body,
    });
    const data = await response.json().catch(() => null);
    return { response, data };
  };

  const first = await trySend(urlWithTokenInPath, Boolean(params.client_token));
  if (first.response.ok) return first.data;

  const errText = JSON.stringify(first.data ?? "");
  const mentionsClientToken = /client-token/i.test(errText);
  const isForbidden = first.response.status === 403;
  const isBadRequest = first.response.status === 400;

  if (mentionsClientToken && !params.client_token) {
    throw new Error("Client-Token não configurado no WhatsApp.");
  }

  if ((isBadRequest || isForbidden) && mentionsClientToken) {
    const second = await trySend(urlWithHeader, Boolean(params.client_token));
    if (second.response.ok) return second.data;
    throw new Error(
      `Falha ao enviar: ${second.response.status} ${JSON.stringify(second.data) ?? ""}`.trim(),
    );
  }

  throw new Error(
    `Falha ao enviar: ${first.response.status} ${JSON.stringify(first.data) ?? ""}`.trim(),
  );
}

export async function getZapiInstanceMeta(params: {
  instance_id: string;
  token: string;
  client_token?: string | null;
}): Promise<{
  ok: boolean;
  httpStatus: number;
  data: any;
}> {
  let response: Response | null = null;
  try {
    response = await fetch(
      `https://api.z-api.io/instances/${encodeURIComponent(params.instance_id)}/token/${encodeURIComponent(params.token)}/me`,
      {
        method: "GET",
        headers: {
          ...(params.client_token ? { "Client-Token": params.client_token } : {}),
        },
      },
    );
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      return { ok: false, httpStatus: response.status, data };
    }
    return { ok: true, httpStatus: response.status, data };
  } catch (err) {
    const httpStatus = response?.status ?? 0;
    const data = response ? await response.json().catch(() => null) : null;
    return { ok: false, httpStatus, data: data ?? String((err as any)?.message ?? "") };
  }
}

export function isZapiResponseActuallyConnected(meData: unknown): {
  connected: boolean;
  explicitDisconnect: boolean;
} {
  if (!meData || typeof meData !== "object") {
    return { connected: false, explicitDisconnect: false };
  }
  const d = meData as Record<string, unknown>;
  const scanKeys = [
    d,
    (d as any).whatsapp ?? null,
    (d as any).me ?? null,
    (d as any).data ?? null,
    (d as any).body ?? null,
    (d as any).response ?? null,
  ];
  const allChunks: string[] = [];
  for (const node of scanKeys) {
    if (!node || typeof node !== "object") continue;
    const n = node as Record<string, unknown>;
    const vals = [
      String(n.status ?? ""),
      String(n.state ?? ""),
      String(n.connectionStatus ?? ""),
      String(n.connected ?? ""),
      String(n.authenticated ?? ""),
      String(n.online ?? ""),
      String(n.disconnected ?? ""),
    ];
    for (const v of vals) allChunks.push(String(v ?? "").toLowerCase());
    const objStr = String(JSON.stringify(node ?? {})).toLowerCase();
    allChunks.push(objStr);
  }
  const union = allChunks.join(" ");
  const explicitDisconnect =
    /\bdisconnected\b|\bdesconectado\b|\boffline\b|\bclosed\b|\bsession.*closed\b|\bsession.*expired\b|\bsession.*invalid\b|\binvalid.*session\b|\bexpired\b|\bsession_disconnected\b|\bsession.*logout\b|\blogout\b|\bnot.?connected\b|\bsem.?conexao\b|\bsem.?conexão\b/.test(
      union,
    );
  if (explicitDisconnect) return { connected: false, explicitDisconnect: true };
  const explicitConnect =
    /\bconnected\b|\bconectado\b|\bonline\b|\bopen\b|\bactive\b|\bconnected_number\b|\bauthenticated\b|\bsession.*ok\b|\bsuccess\b|\btrue\b/.test(
      union,
    );
  const phonePieces = [
    d.phone,
    d.telephone,
    d.id,
    (d as any).whatsapp?.phone,
    (d as any).whatsapp?.id,
    (d as any).me?.phone,
    (d as any).me?.id,
    (d as any).connectedNumber,
    (d as any).connected_number,
    (d as any).idInstance,
    (d as any).id_instance,
    (d as any).data?.phone,
    (d as any).data?.telephone,
    (d as any).data?.id,
    (d as any).response?.phone,
    (d as any).response?.telephone,
    (d as any).remoteJid,
    (d as any).wid,
  ];
  let hasAnyPhone = false;
  for (const raw of phonePieces) {
    if (!raw) continue;
    const s = typeof raw === "number" ? String(raw) : String(raw ?? "");
    const digits = s.replace(/\D/g, "");
    if (digits.length >= 10 && digits.length <= 15) {
      hasAnyPhone = true;
      break;
    }
  }
  return {
    connected: explicitConnect || hasAnyPhone,
    explicitDisconnect: false,
  };
}

export async function refreshOneWhatsAppInstanceStatusLive(params: {
  supabase: any;
  row: {
    user_id?: string | null;
    instance_id?: string | null;
    token?: string | null;
    client_token?: string | null;
    status?: string | null;
  };
  filterMode?: "by_instance_id" | "by_user_id";
  stickyConnected?: boolean;
}): Promise<"connected" | "disconnected" | null> {
  const mode = params.filterMode ?? (params.row.instance_id ? "by_instance_id" : "by_user_id");
  const instanceId = String(params.row.instance_id ?? "").trim();
  const token = String(params.row.token ?? "").trim();
  const userId = String(params.row.user_id ?? "").trim();
  const prevStatus = (String(params.row.status ?? "").trim() as any) || null;
  if ((!instanceId || !token)) {
    return prevStatus;
  }
  let result: { connected: boolean; explicitDisconnect: boolean } | null = null;
  let fetchOk = false;
  let httpStatus: number | null = null;
  let explicitDisconnectSignal = false;
  try {
    const meta = await getZapiInstanceMeta({
      instance_id: instanceId,
      token,
      client_token: params.row.client_token ?? undefined,
    });
    httpStatus = meta.httpStatus;
    fetchOk = meta.ok;
    if (meta.ok) {
      result = isZapiResponseActuallyConnected(meta.data);
      explicitDisconnectSignal = result.explicitDisconnect;
    } else {
      explicitDisconnectSignal = true;
      result = { connected: false, explicitDisconnect: true };
    }
  } catch (_err) {
    fetchOk = false;
    result = { connected: false, explicitDisconnect: false };
  }

  const sticky = Boolean(params.stickyConnected);
  let nextStatus: "connected" | "disconnected" | null = prevStatus;

  if (fetchOk && result) {
    if (result.connected) {
      nextStatus = "connected";
    } else if (explicitDisconnectSignal || result.explicitDisconnect) {
      nextStatus = "disconnected";
    } else {
      if (sticky && prevStatus === "connected") {
        nextStatus = "connected";
      } else {
        nextStatus = prevStatus === "connected" ? "connected" : "disconnected";
      }
    }
  } else {
    const httpStatusSafe: number = httpStatus ?? 0;
    if (explicitDisconnectSignal && (httpStatusSafe === 0 || httpStatusSafe >= 400)) {
      nextStatus = "disconnected";
    } else if (result?.explicitDisconnect) {
      nextStatus = "disconnected";
    } else if (sticky && prevStatus === "connected" && !explicitDisconnectSignal && httpStatusSafe < 400) {
      nextStatus = "connected";
    } else if (!sticky) {
      nextStatus = prevStatus ?? "disconnected";
    } else if (prevStatus === "connected") {
      if (httpStatusSafe === 0 || httpStatusSafe >= 500 || httpStatusSafe === 404 || httpStatusSafe === 401 || httpStatusSafe === 403) {
        nextStatus = "disconnected";
      } else {
        nextStatus = "connected";
      }
    } else {
      nextStatus = prevStatus ?? "disconnected";
    }
  }

  try {
    const q = params.supabase
      .from("whatsapp_instances")
      .update({ status: nextStatus });
    if (mode === "by_instance_id") {
      await q.eq("instance_id", instanceId);
    } else if (userId) {
      await q.eq("user_id", userId);
    } else {
      await q.eq("instance_id", instanceId);
    }
  } catch {}
  return nextStatus;
}

async function updateZapiWebhook(params: {
  instance_id: string;
  token: string;
  client_token?: string | null;
  endpoint: string;
  value: string;
  extraBody?: Record<string, unknown>;
}) {
  const response = await fetch(
    `https://api.z-api.io/instances/${encodeURIComponent(params.instance_id)}/token/${encodeURIComponent(params.token)}/${params.endpoint}`,
    {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        ...(params.client_token ? { "Client-Token": params.client_token } : {}),
      },
      body: JSON.stringify({
        value: params.value,
        ...(params.extraBody ?? {}),
      }),
    },
  );
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(
      `Falha ao configurar webhook ${params.endpoint}: ${response.status} ${JSON.stringify(data) ?? ""}`.trim(),
    );
  }
  return data;
}

async function getAtendimentoWhatsAppConfig() {
  const cacheKey = "__autobot_atendimento_wa_config_cache";
  const globalAny = globalThis as any;
  const now = Date.now();
  if (globalAny[cacheKey] && globalAny[cacheKey].value && (now - globalAny[cacheKey].updatedAtMs) < 60_000) {
    return globalAny[cacheKey].value as Awaited<ReturnType<typeof getAtendimentoWhatsAppConfig>>;
  }
  const admin = createSupabaseAdminClient();
  const { data: profile } = await admin
    .from("profiles")
    .select("user_id, email")
    .ilike("email", ATENDIMENTO_EMAIL)
    .maybeSingle();

  const userId = String((profile as any)?.user_id ?? "").trim();
  if (!userId) {
    return null;
  }

  const { data: wa } = await admin
    .from("whatsapp_instances")
    .select("instance_id, token, client_token, status, phone")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const canSend =
    Boolean((wa as any)?.instance_id) &&
    Boolean((wa as any)?.token);

  if (!canSend) {
    return null;
  }

  const config = {
    instance_id: String((wa as any).instance_id),
    token: String((wa as any).token),
    client_token: String((wa as any)?.client_token ?? "").trim() || null,
    instance_phone_digits_only: normalizePhoneDigitsOnly(String((wa as any)?.phone ?? "")),
  };
  globalAny[cacheKey] = { value: config, updatedAtMs: now };
  return config;
}

const __autobotWebhookRefreshCache: { lastUrl: string | null; lastAtMs: number } = {
  lastUrl: null,
  lastAtMs: 0,
};

export async function sendAtendimentoWhatsAppText(params: {
  phone: string;
  message: string;
  baseUrl?: string | null;
  allowNoInbound?: boolean;
  admin?: any;
  conversationId?: string | null;
}) {
  const config = await getAtendimentoWhatsAppConfig();
  if (!config) {
    throw new Error("WhatsApp do atendimento não configurado.");
  }

  const normalizedDest = normalizePhoneDigitsOnly(params.phone);
  const internalNotificationPhones = new Set(
    getExperimentalClassInternalStaffPhoneNumbers().map((value) =>
      normalizePhoneDigitsOnly(value),
    ),
  );

  if (normalizedDest && !internalNotificationPhones.has(normalizedDest)) {
    const instancePhoneDigits = normalizePhoneDigitsOnly(String(config.instance_phone_digits_only ?? ""));
    if (instancePhoneDigits && areBrazilianPhonesEquivalent(normalizedDest, instancePhoneDigits)) {
      return {
        ok: false,
        skipped: true,
        reason: "self_instance_phone_refused_to_prevent_infinite_loop_equivalent_br",
        phone: normalizedDest,
      };
    }
    const allInstanceBlocklist = await loadAllInstancePhoneBlocklist();
    if (destinationIsInstancePhone(normalizedDest, allInstanceBlocklist, null)) {
      return {
        ok: false,
        skipped: true,
        reason: "self_instance_phone_refused_blocklist_matched_whatsapp_instances",
        phone: normalizedDest,
      };
    }
  }

  let resolvedConversationIdForDedupe: string | null = null;

  if (normalizedDest && !internalNotificationPhones.has(normalizedDest)) {
    const admin = params.admin || createSupabaseAdminClient();
    const passedConversationId = String(params.conversationId ?? "").trim();

    if (passedConversationId) {
      resolvedConversationIdForDedupe = passedConversationId;
    } else {
      const { data: leadRow } = await admin
        .from("atendimento_leads")
        .select("id")
        .ilike("phone", `%${normalizedDest}%`)
        .limit(1)
        .maybeSingle();

      if (leadRow?.id) {
        const { data: conv } = await admin
          .from("atendimento_conversations")
          .select("id")
          .eq("lead_id", String((leadRow as any).id))
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        const conversationId = String((conv as any)?.id ?? "").trim();

        if (!conversationId) {
          return {
            ok: false,
            skipped: true,
            reason: "no_conversation_found_for_lead",
            phone: normalizedDest,
          };
        }

        resolvedConversationIdForDedupe = conversationId;
      } else {
        return {
          ok: false,
          skipped: true,
          reason: "unknown_lead_no_prior_inbound",
          phone: normalizedDest,
        };
      }
    }

    if (resolvedConversationIdForDedupe && !Boolean(params.allowNoInbound)) {
      const { count: inboundCount } = await admin
        .from("atendimento_messages")
        .select("id", { count: "exact", head: true })
        .eq("conversation_id", resolvedConversationIdForDedupe)
        .eq("sender_role", "lead");

      if (Number(inboundCount ?? 0) <= 0) {
        return {
          ok: false,
          skipped: true,
          reason: "no_prior_inbound_message_from_lead",
          phone: normalizedDest,
        };
      }
    }

    const messageText = String(params.message ?? "").trim();
    if (messageText && resolvedConversationIdForDedupe) {
      const dedupeWindowStartUtc = new Date(Date.now() - 60 * 60_000).toISOString();
      const dedupeGraceEndUtc = new Date(Date.now() - 15_000).toISOString();
      try {
        const { count: duplicates } = await admin
          .from("atendimento_messages")
          .select("id", { count: "exact", head: true })
          .eq("conversation_id", resolvedConversationIdForDedupe)
          .in("sender_role", ["bot", "attendant"])
          .eq("content_text", messageText)
          .gte("sent_at", dedupeWindowStartUtc)
          .lte("sent_at", dedupeGraceEndUtc)
          .limit(1);
        if (Number(duplicates ?? 0) > 0) {
          return {
            ok: false,
            skipped: true,
            reason: "duplicate_bot_message_within_60min_window",
            phone: normalizedDest,
            conversationId: resolvedConversationIdForDedupe,
          };
        }
      } catch (_e) {}
    }
  }

  const baseUrl = String(params.baseUrl ?? "").trim().replace(/\/$/, "");
  const now = Date.now();
  if (baseUrl) {
    const webhookUrl = buildAuthorizedZapiWebhookUrl(baseUrl);
    if (webhookUrl !== __autobotWebhookRefreshCache.lastUrl || (now - __autobotWebhookRefreshCache.lastAtMs) > 15 * 60_000) {
      __autobotWebhookRefreshCache.lastUrl = webhookUrl;
      __autobotWebhookRefreshCache.lastAtMs = now;
      updateZapiWebhook({
        instance_id: config.instance_id,
        token: config.token,
        client_token: config.client_token,
        endpoint: "update-every-webhooks",
        value: webhookUrl,
        extraBody: { notifySentByMe: true },
      }).catch(() => {});
    }
  }

  const result = await sendZapiText({
    instance_id: config.instance_id,
    token: config.token,
    client_token: config.client_token,
    phone: params.phone,
    message: params.message,
    self_instance_phone_digits_only: String(config.instance_phone_digits_only ?? "").trim() || null,
  });

  return result;
}

export async function sendAtendimentoWhatsAppTextBatch(params: {
  phone: string;
  messages: string[];
  baseUrl?: string | null;
  admin?: any;
  conversationId?: string | null;
  insertIntoConversation?: boolean;
  allowNoInbound?: boolean;
}) {
  const { phone, messages, baseUrl, admin, conversationId, insertIntoConversation = Boolean(admin && conversationId), allowNoInbound } = params;
  const safeMessages = (messages ?? []).filter((msg) => typeof msg === "string" && msg.trim().length > 0);
  if (!safeMessages.length) return { results: [], insertedRows: [] };

  const sends = safeMessages.map(async (message) => {
    try {
      const r = await sendAtendimentoWhatsAppText({ phone, message, baseUrl, allowNoInbound, admin, conversationId });
      return { ok: true, message, result: r };
    } catch (e) {
      return { ok: false, message, error: String((e as any)?.message ?? "") };
    }
  });

  const results = await Promise.allSettled(sends).then((out) =>
    out.map((o) => {
      if (o.status !== "fulfilled") return { ok: false, message: "", error: String(o.reason ?? "settled_rejected") };
      return o.value;
    }),
  );

  const insertedRows = await (async () => {
    if (!insertIntoConversation || !admin || !conversationId) return [] as any[];
    return Promise.allSettled(
      safeMessages.map((contentText) =>
        admin
          .from("atendimento_messages")
          .insert({
            conversation_id: conversationId,
            sender_role: "bot",
            content_text: contentText,
            media_type: "text",
            status: "entregue",
            sent_at: new Date().toISOString(),
            delivered_at: new Date().toISOString(),
          })
          .select("*")
          .maybeSingle(),
      ),
    ).then((outs) =>
      outs
        .map((o, idx) => {
        if (o.status !== "fulfilled") return null;
        const v: any = o.value;
        return { index: idx, row: (v?.data ?? null) as Record<string, unknown> | null, error: v?.error ?? null };
      })
        .filter(Boolean) as Array<{ index: number; row: Record<string, unknown> | null; error: any }>,
    );
  })();

  return {
    results,
    insertedRows,
  };
}

export async function sendAtendimentoDailyLeadSummary(now = new Date()) {
  const admin = createSupabaseAdminClient();
  const nowIso = now.toISOString();
  const summaryDate = localDateInTimeZone(now, ATENDIMENTO_DAILY_SUMMARY_TIME_ZONE);
  const localTime = localTimePartsInTimeZone(now, ATENDIMENTO_DAILY_SUMMARY_TIME_ZONE);
  if (localTime.hour < ATENDIMENTO_DAILY_SUMMARY_TRIGGER_HOUR) {
    return {
      ok: true as const,
      skipped: true as const,
      reason: "before_trigger_time",
      summaryDate,
      leadsCount: null,
    };
  }

  const nextSummaryDate = addDaysToLocalDate(summaryDate, 1);
  const rangeStartIso = zonedDateTimeToUtcIso({
    date: summaryDate,
    time: "00:00",
    timeZone: ATENDIMENTO_DAILY_SUMMARY_TIME_ZONE,
  });
  const rangeEndIso = zonedDateTimeToUtcIso({
    date: nextSummaryDate,
    time: "00:00",
    timeZone: ATENDIMENTO_DAILY_SUMMARY_TIME_ZONE,
  });

  const { data: existingRun, error: existingRunError } = await admin
    .from("atendimento_daily_summary_runs")
    .select("summary_date, sent_at, attempt_count, leads_count")
    .eq("summary_date", summaryDate)
    .maybeSingle();

  if (existingRunError) {
    throw new Error(existingRunError.message || "Falha ao consultar o resumo diario do atendimento.");
  }

  const previousLeadsCount = Number((existingRun as any)?.leads_count ?? 0) || 0;
  const previousSentAt = existingRun?.sent_at ? String(existingRun.sent_at).trim() : null;
  const previousSentWithZero = previousSentAt && previousLeadsCount <= 0;

  if (previousSentAt && !previousSentWithZero) {
    return {
      ok: true as const,
      skipped: true as const,
      reason: "already_sent",
      summaryDate,
      leadsCount: previousLeadsCount || null,
    };
  }

  const nextAttemptCount = Number((existingRun as any)?.attempt_count ?? 0) + 1;
  const leasePayload: Record<string, unknown> = {
    summary_date: summaryDate,
    timezone: ATENDIMENTO_DAILY_SUMMARY_TIME_ZONE,
    sent_at: null,
    last_attempt_at: nowIso,
    attempt_count: nextAttemptCount,
    last_error: null,
    leads_count: existingRun && !previousSentWithZero ? (existingRun as any).leads_count ?? null : null,
  };

  if (existingRun?.summary_date) {
    const matchFilter = previousSentWithZero
      ? admin.from("atendimento_daily_summary_runs").update(leasePayload).eq("summary_date", summaryDate).eq("sent_at", previousSentAt as string)
      : admin.from("atendimento_daily_summary_runs").update(leasePayload).eq("summary_date", summaryDate).is("sent_at", null);
    const { error: updateLeaseError } = await matchFilter;
    if (updateLeaseError) {
      throw new Error(updateLeaseError.message || "Falha ao atualizar a tentativa do resumo diario do atendimento.");
    }
  } else {
    const { error: insertLeaseError } = await admin.from("atendimento_daily_summary_runs").insert(leasePayload);
    if (insertLeaseError) {
      const code = String((insertLeaseError as any)?.code ?? "").trim();
      if (code === "23505") {
        return {
          ok: true as const,
          skipped: true as const,
          reason: "already_reserved",
          summaryDate,
          leadsCount: null,
        };
      }
      throw new Error(insertLeaseError.message || "Falha ao reservar o resumo diario do atendimento.");
    }
  }

  let leadsCount = 0;
  try {
    leadsCount = await countAtendimentoDailyExperimentalClassBookings({
      rangeStartIso,
      rangeEndIso,
    });
  } catch (error) {
    await admin
      .from("atendimento_daily_summary_runs")
      .update({
        last_attempt_at: nowIso,
        last_error: error instanceof Error ? error.message : String(error),
      })
      .eq("summary_date", summaryDate);
    throw error;
  }

  if (leadsCount <= 0) {
    try {
      await admin
        .from("atendimento_daily_summary_runs")
        .update({
          last_attempt_at: nowIso,
          last_error: "skip_zero_leads_do_not_notify",
          attempt_count: nextAttemptCount,
        })
        .eq("summary_date", summaryDate);
    } catch {}
    return {
      ok: true as const,
      skipped: true as const,
      reason: "zero_leads_skip_send",
      summaryDate,
      leadsCount: 0,
    };
  }

  try {
    await sendAtendimentoWhatsAppText({
      phone: ATENDIMENTO_DAILY_SUMMARY_PHONE,
      message: buildAtendimentoDailySummaryMessage(leadsCount),
    });

    await admin
      .from("atendimento_daily_summary_runs")
      .update({
        leads_count: leadsCount,
        sent_at: new Date().toISOString(),
        last_attempt_at: nowIso,
        last_error: null,
      })
      .eq("summary_date", summaryDate);

    return { ok: true as const, skipped: false as const, summaryDate, leadsCount };
  } catch (error) {
    await admin
      .from("atendimento_daily_summary_runs")
      .update({
        last_attempt_at: nowIso,
        last_error: error instanceof Error ? error.message : String(error),
      })
      .eq("summary_date", summaryDate);
    throw error;
  }
}

export async function sendExperimentalClassStartNotifications(now = new Date()) {
  const admin = createSupabaseAdminClient();
  const nowIso = now.toISOString();
  const nowMs = now.getTime();
  const lookbackMinutes = 60 * 72; // 3 dias - recupera disparos perdidos em deploy/erros
  const forwardMinutes = 720;
  const candidateWindowStartIso = new Date(nowMs - lookbackMinutes * 60_000).toISOString();
  const candidateWindowEndIso = new Date(nowMs + forwardMinutes * 60_000).toISOString();
  const PROF_TZ = (
    process.env.EXPERIMENTAL_CLASS_PROFESSOR_TIME_ZONE ||
    process.env.ATENDIMENTO_PROFESSOR_TIME_ZONE ||
    ATENDIMENTO_PROFESSOR_TIME_ZONE
  ).trim();

  const bookingsByLeadId = new Map<string, any>();
  const cancelledLeadBookingIds = new Set<string>();
  const cancelledByHistoryLeadIds = new Set<string>();
  const sentCompositeKeys = new Set<string>();
  const latestLessonLinkByLeadId = new Map<string, string | null>();
  const experimentalLeadSelectBase =
    "id, full_name, phone, status, funnel_stage, experimental_class_professor_date, experimental_class_lead_date, experimental_class_professor_time, experimental_class_lead_time, experimental_class_professor_start_at, experimental_class_lead_start_at, experimental_class_professor_name, experimental_class_professor_phone";
  const experimentalLeadSelectLocation = ", cpf, city, state, country, timezone, origin";
  const experimentalLeadSelectWithRegistered =
    experimentalLeadSelectBase +
    ", experimental_class_registered_attendant_notification_sent_at" +
    experimentalLeadSelectLocation;
  const experimentalLeadSelectWithoutRegistered = experimentalLeadSelectBase + experimentalLeadSelectLocation;
  const fullExperimentalLeadSelectWithRegistered =
    experimentalLeadSelectBase +
    ", experimental_class_status, experimental_class_registered_attendant_notification_sent_at" +
    experimentalLeadSelectLocation;
  const fullExperimentalLeadSelectWithoutRegistered =
    experimentalLeadSelectBase + ", experimental_class_status" + experimentalLeadSelectLocation;

  // Step 1: Tabela real de bookings
  {
    const bookingsSelectWithLessonLink =
      "id, lead_id, conversation_id, status, lesson_link, professor_timezone, lead_timezone, professor_date, professor_time, professor_start_at, lead_date, lead_time, lead_start_at, student_start_notification_sent_at, attendant_start_notification_sent_at, post_attendance_message_sent_at, attendance_status, attendance_checked_at, created_at, updated_at, assigned_professor_name, assigned_professor_phone";
    const bookingsSelectWithoutLessonLink =
      "id, lead_id, conversation_id, status, professor_timezone, lead_timezone, professor_date, professor_time, professor_start_at, lead_date, lead_time, lead_start_at, student_start_notification_sent_at, attendant_start_notification_sent_at, post_attendance_message_sent_at, attendance_status, attendance_checked_at, created_at, updated_at, assigned_professor_name, assigned_professor_phone";

    let data: any[] | null = null;
    try {
      const r1 = await admin
        .from("atendimento_experimental_class_bookings")
        .select(bookingsSelectWithLessonLink)
        .in("status", ["scheduled", "booked", "in_progress"])
        .gte("professor_start_at", candidateWindowStartIso)
        .lte("professor_start_at", candidateWindowEndIso)
        .order("professor_start_at", { ascending: true });
      if (r1.error && isExperimentalClassBookingsLessonLinkColumnUnavailable(r1.error)) {
        const r2 = await admin
          .from("atendimento_experimental_class_bookings")
          .select(bookingsSelectWithoutLessonLink)
          .in("status", ["scheduled", "booked", "in_progress"])
          .gte("professor_start_at", candidateWindowStartIso)
          .lte("professor_start_at", candidateWindowEndIso)
          .order("professor_start_at", { ascending: true });
        if (!r2.error) data = r2.data as any[];
      } else if (!r1.error) {
        data = r1.data as any[];
      }
    } catch (_e) {
      data = null;
    }

    for (const booking of (data ?? []) as any[]) {
      const leadId = String(booking?.lead_id ?? "").trim();
      const status = String(booking?.status ?? "").trim().toLowerCase();
      if (!leadId) continue;
      if (status === "cancelled") {
        cancelledLeadBookingIds.add(leadId);
        continue;
      }
      if (status !== "scheduled" && status !== "booked" && status !== "in_progress") continue;
      if (bookingsByLeadId.has(leadId)) continue;
      bookingsByLeadId.set(leadId, {
        ...booking,
        source: "table",
      });
    }
  }

  // Step 2: Leads com experimental_class_professor_start_at na janela (agendamentos feitos no painel manual sem tabela bookings)
  const extraLeadIds: string[] = [];
  try {
    let leadsData: any[] | null = null;
    const leadsQ = await admin
      .from("atendimento_leads")
      .select(experimentalLeadSelectWithRegistered)
      .gte("experimental_class_professor_start_at", candidateWindowStartIso)
      .lte("experimental_class_professor_start_at", candidateWindowEndIso);
    if (
      leadsQ.error &&
      extractUndefinedColumnName((leadsQ.error as any)?.message) ===
        "experimental_class_registered_attendant_notification_sent_at"
    ) {
      const fallbackLeadsQ = await admin
        .from("atendimento_leads")
        .select(experimentalLeadSelectWithoutRegistered)
        .gte("experimental_class_professor_start_at", candidateWindowStartIso)
        .lte("experimental_class_professor_start_at", candidateWindowEndIso);
      if (!fallbackLeadsQ.error) leadsData = (fallbackLeadsQ.data as any[]) ?? [];
    } else if (!leadsQ.error) {
      leadsData = (leadsQ.data as any[]) ?? [];
    }
    if (Array.isArray(leadsData)) {
      for (const row of leadsData) {
        const id = String(row?.id ?? "").trim();
        if (!id) continue;
        extraLeadIds.push(id);
      }
    }
  } catch (_e) {}

  // Step 3: Todos os leadIds para buscar no history / detalhes completos
  const allLeadIds = Array.from(new Set<string>([...Array.from(bookingsByLeadId.keys()), ...extraLeadIds]));

  let fullLeads: any[] = [];
  if (allLeadIds.length > 0) {
    try {
      const r = await admin
        .from("atendimento_leads")
        .select(fullExperimentalLeadSelectWithRegistered)
        .in("id", allLeadIds);
      if (
        r.error &&
        extractUndefinedColumnName((r.error as any)?.message) ===
          "experimental_class_registered_attendant_notification_sent_at"
      ) {
        const fallbackR = await admin
          .from("atendimento_leads")
          .select(fullExperimentalLeadSelectWithoutRegistered)
          .in("id", allLeadIds);
        if (!fallbackR.error) fullLeads = (fallbackR.data as any[]) ?? [];
      } else if (!r.error) {
        fullLeads = (r.data as any[]) ?? [];
      }
    } catch (_e) {
      fullLeads = [];
    }
  }

  // Step 4: History events (scheduled / cancelled / link / notifications)
  if (allLeadIds.length > 0) {
    let historyEvents: any[] = [];
    try {
      const r = await admin
        .from("atendimento_history_events")
        .select("id, lead_id, event_type, conversation_id, created_at, details")
        .in("lead_id", allLeadIds)
        .in("event_type", [
          "experimental_class_date_selected",
          "experimental_class_time_selected",
          "experimental_class_scheduled",
          "experimental_class_cancelled",
          "experimental_class_link_updated",
          "experimental_class_student_start_notification_sent",
          "experimental_class_attendant_start_notification_sent",
          "experimental_class_registered_attendant_start_notification_sent",
        ])
        .order("created_at", { ascending: false });
      if (!r.error) historyEvents = (r.data as any[]) ?? [];
    } catch (_e) {
      historyEvents = [];
    }

    for (const event of historyEvents) {
      const leadId = String(event?.lead_id ?? "");
      if (!leadId) continue;
      const eventType = String(event?.event_type ?? "").trim().toLowerCase();
      const details = ((event as any)?.details ?? {}) as Record<string, unknown>;
      const eventCreatedAt = String((event as any)?.created_at ?? "").trim();
      const lessonLink = String(details.lesson_link ?? "").trim() || null;

      if (eventType === "experimental_class_cancelled") {
        cancelledByHistoryLeadIds.add(leadId);
        continue;
      }

      if (eventType === "experimental_class_link_updated") {
        if (!latestLessonLinkByLeadId.has(leadId)) {
          latestLessonLinkByLeadId.set(leadId, lessonLink);
        }
        continue;
      }

      if (eventType === "experimental_class_student_start_notification_sent") {
        const eventStartAt = String(details?.start_at ?? details?.professor_start_at ?? "").trim();
        const eventLeadId = leadId;
        if (eventStartAt && eventLeadId)
          sentCompositeKeys.add(`${eventLeadId}|${eventStartAt}|student`);
        continue;
      }
      if (eventType === "experimental_class_attendant_start_notification_sent") {
        const eventStartAt = String(details?.start_at ?? details?.professor_start_at ?? "").trim();
        const eventLeadId = leadId;
        if (eventStartAt && eventLeadId)
          sentCompositeKeys.add(`${eventLeadId}|${eventStartAt}|attendant`);
        continue;
      }
      if (eventType === "experimental_class_registered_attendant_start_notification_sent") {
        const eventStartAt = String(details?.start_at ?? details?.professor_start_at ?? "").trim();
        const eventLeadId = leadId;
        if (eventStartAt && eventLeadId)
          sentCompositeKeys.add(`${eventLeadId}|${eventStartAt}|registeredAttendant`);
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
          id: String(event?.id ?? ""),
          lead_id: leadId,
          conversation_id: String(event?.conversation_id ?? ""),
          status: bookingStatus,
          lesson_link: lessonLink,
          student_start_notification_sent_at: null,
          attendant_start_notification_sent_at: null,
          attendance_status: null,
          attendance_checked_at: null,
          professor_timezone: String(details.professor_timezone ?? "").trim() || PROF_TZ,
          lead_timezone: String(details.lead_timezone ?? "").trim(),
          professor_date: String(details.professor_date ?? ""),
          professor_time: String(details.professor_time ?? ""),
          professor_start_at: String(details.professor_start_at ?? ""),
          lead_date: String(details.lead_date ?? ""),
          lead_time: String(details.lead_time ?? ""),
          lead_start_at: String(details.lead_start_at ?? details.professor_start_at ?? ""),
          created_at: eventCreatedAt,
          source: "history",
        });
      }
    }

    // Step 5: Preenche notificações enviadas (sent_at) via history no booking mergeado
    for (const event of historyEvents) {
      const leadId = String(event?.lead_id ?? "");
      if (!leadId) continue;
      const eventType = String(event?.event_type ?? "").trim().toLowerCase();
      const eventCreatedAt = String((event as any)?.created_at ?? "").trim();
      const currentBooking = bookingsByLeadId.get(leadId);
      if (!currentBooking) continue;
      const details = ((event as any)?.details ?? {}) as Record<string, unknown>;
      const currentProfessorStartAt = String((currentBooking as any)?.professor_start_at ?? "").trim();
      const currentLeadStartAt = String((currentBooking as any)?.lead_start_at ?? currentProfessorStartAt).trim();
      const eventStartAt = String(details?.start_at ?? details?.lead_start_at ?? details?.professor_start_at ?? "").trim();
      if (
        eventType === "experimental_class_student_start_notification_sent" &&
        !String(currentBooking.student_start_notification_sent_at ?? "").trim() &&
        eventStartAt &&
        (eventStartAt === currentLeadStartAt || eventStartAt === currentProfessorStartAt)
      ) {
        bookingsByLeadId.set(leadId, { ...currentBooking, student_start_notification_sent_at: eventCreatedAt });
      }
      if (
        eventType === "experimental_class_attendant_start_notification_sent" &&
        !String(currentBooking.attendant_start_notification_sent_at ?? "").trim() &&
        eventStartAt &&
        eventStartAt === currentProfessorStartAt
      ) {
        bookingsByLeadId.set(leadId, { ...currentBooking, attendant_start_notification_sent_at: eventCreatedAt });
      }
    }

    // Step 5b: Sobrescreve SEMPRE lesson_link dos bookings com o valor mais novo do history
    // (evita race condition onde link foi adicionado APÓS booking ser mergeado da tabela)
    for (const [leadId, latestLink] of latestLessonLinkByLeadId.entries()) {
      const currentBooking = bookingsByLeadId.get(leadId);
      if (!currentBooking) continue;
      const cleanLatest = String(latestLink ?? "").trim();
      if (!cleanLatest) continue;
      const currentLink = String(currentBooking.lesson_link ?? "").trim();
      if (currentLink !== cleanLatest) {
        bookingsByLeadId.set(leadId, { ...currentBooking, lesson_link: cleanLatest });
      }
    }
  }

  // Step 6: draft via experimental_class_lead/professor fields (agendamento manual no painel sem booking)
  for (const row of fullLeads as any[]) {
    const leadId = String(row?.id ?? "").trim();
    if (!leadId) continue;
    if (cancelledLeadBookingIds.has(leadId) || cancelledByHistoryLeadIds.has(leadId)) continue;
    if (bookingsByLeadId.has(leadId)) continue;

    const professorStart = String(row?.experimental_class_professor_start_at ?? "").trim();
    if (!professorStart) continue;

    bookingsByLeadId.set(leadId, {
      id: `draft-${leadId}`,
      lead_id: leadId,
      conversation_id: null,
      status: "scheduled",
      lesson_link: latestLessonLinkByLeadId.get(leadId) || null,
      student_start_notification_sent_at: null,
      attendant_start_notification_sent_at: null,
      registered_attendant_start_notification_sent_at: null,
      attendance_status: null,
      attendance_checked_at: null,
      professor_timezone: PROF_TZ,
      lead_timezone: resolveLeadTimeZoneFromRecord({
        lead: row as Record<string, unknown>,
        fallbackTimeZone: String(row?.timezone ?? "").trim() || null,
      }),
      professor_date: String(row?.experimental_class_professor_date ?? ""),
      professor_time: String(row?.experimental_class_professor_time ?? ""),
      professor_start_at: professorStart,
      lead_date: String(row?.experimental_class_lead_date ?? ""),
      lead_time: String(row?.experimental_class_lead_time ?? ""),
      lead_start_at: String(row?.experimental_class_lead_start_at ?? professorStart),
      created_at: nowIso,
      source: "draft",
    });
  }

  // Step 7: Filter dentro da janela e preparar bookingRows
  const bookingRows: any[] = [];
  for (const booking of Array.from(bookingsByLeadId.values())) {
    const status = String(booking?.status ?? "").trim().toLowerCase();
    const leadId = String(booking?.lead_id ?? "").trim();
    if (!leadId) continue;
    if (status === "cancelled") continue;
    if (status !== "scheduled" && status !== "booked" && status !== "in_progress") continue;
    if (cancelledByHistoryLeadIds.has(leadId)) continue;

    const startAt = String(booking?.professor_start_at ?? "");
    if (startAt && startAt >= candidateWindowStartIso && startAt <= candidateWindowEndIso) {
      bookingRows.push(booking);
    }
  }

  const leadsById = new Map(
    (fullLeads ?? []).map((lead) => [String((lead as any)?.id ?? "").trim(), lead]),
  );

  let studentSent = 0;
  let studentFailed = 0;
  let attendantSent = 0;
  let attendantFailed = 0;
  let registeredAttendantSent = 0;
  let registeredAttendantFailed = 0;
  let missingLessonLink = 0;
  let missingProfessor = 0;
  let missingStudentPhone = 0;
  let missingRequiredDestinations = 0;

  async function setBookingNotificationSentAt(params: {
    bookingId: string;
    column:
      | "student_start_notification_sent_at"
      | "attendant_start_notification_sent_at";
    nowIso: string;
  }) {
    try {
      const fullUpdate = await admin
        .from("atendimento_experimental_class_bookings")
        .update({
          [params.column]: params.nowIso,
        } as any)
        .eq("id", params.bookingId);
      if (fullUpdate.error && isExperimentalClassBookingsNotificationSentColumnsUnavailable(fullUpdate.error)) {
        await admin
          .from("atendimento_experimental_class_bookings")
          .update({ updated_at: params.nowIso })
          .eq("id", params.bookingId);
      }
    } catch {
      try {
        await admin
          .from("atendimento_experimental_class_bookings")
          .update({ updated_at: params.nowIso })
          .eq("id", params.bookingId);
      } catch {
        /* noop */
      }
    }
  }

  for (const booking of bookingRows) {
    const bookingId = String((booking as any)?.id ?? "").trim();
    const leadId = String((booking as any)?.lead_id ?? "").trim();
    const conversationId = String((booking as any)?.conversation_id ?? "").trim() || null;
    const lessonLink =
      String((booking as any)?.lesson_link ?? "").trim() ||
      latestLessonLinkByLeadId.get(leadId) ||
      "";
    const professorStartAtRaw = String((booking as any)?.professor_start_at ?? "").trim();
    const leadStartAtRaw = String((booking as any)?.lead_start_at ?? professorStartAtRaw).trim();
    const professorStartAtMs = new Date(professorStartAtRaw).getTime();
    let leadStartAtMs = new Date(leadStartAtRaw).getTime();

    if (
      !bookingId ||
      !leadId ||
      !Number.isFinite(professorStartAtMs) ||
      !Number.isFinite(leadStartAtMs)
    ) continue;

    let lead = leadsById.get(leadId) as any;
    if (!String(lead?.phone ?? "").trim()) {
      try {
        const { data: fallbackLead } = await admin
          .from("atendimento_leads")
          .select(
            "id, full_name, phone, timezone, experimental_class_professor_name, experimental_class_professor_phone",
          )
          .eq("id", leadId)
          .maybeSingle();
        if (fallbackLead?.id) {
          lead = {
            ...(lead ?? {}),
            ...fallbackLead,
          };
        }
      } catch {
        /* noop */
      }
    }
    const leadPhone = String(lead?.phone ?? "").trim();
    const leadFirstName = getLeadFirstName(lead?.full_name);
    const leadFullName = getLeadFullName(lead?.full_name);

    if (!lessonLink) {
      missingLessonLink += 1;
      continue;
    }

    const resolvedProfessor = resolveExperimentalClassAssignedProfessorPhone({
      bookingAssignedPhone: String((booking as any)?.assigned_professor_phone ?? "").trim(),
      bookingAssignedName: String((booking as any)?.assigned_professor_name ?? "").trim(),
      flatAssignedPhone: String(lead?.experimental_class_professor_phone ?? "").trim(),
      flatAssignedName: String(lead?.experimental_class_professor_name ?? "").trim(),
    });
    if (!resolvedProfessor) {
      missingProfessor += 1;
      console.error(
        `[cron-exp-bookings] booking ${bookingId} / lead ${leadId}: professor não atribuído - pulando apenas notificação do professor, enviando aluno e atend cadastrado`,
      );
    }

    const cachedStudentSent =
      Boolean(String((booking as any)?.student_start_notification_sent_at ?? "").trim()) ||
      sentCompositeKeys.has(`${leadId}|${professorStartAtRaw}|student`) ||
      sentCompositeKeys.has(`${leadId}|${leadStartAtRaw}|student`);
    const cachedAttendantSent =
      Boolean(String((booking as any)?.attendant_start_notification_sent_at ?? "").trim()) ||
      sentCompositeKeys.has(`${leadId}|${professorStartAtRaw}|attendant`);
    const cachedRegisteredAttendantSent =
      Boolean(String((booking as any)?.registered_attendant_start_notification_sent_at ?? "").trim()) ||
      sentCompositeKeys.has(`${leadId}|${professorStartAtRaw}|registeredAttendant`);

    if (
      Number.isFinite(professorStartAtMs) &&
      Number.isFinite(leadStartAtMs) &&
      Math.abs(professorStartAtMs - leadStartAtMs) > 12 * 60 * 60 * 1000
    ) {
      console.warn(
        `[cron-exp-bookings] coerção start_at booking=${bookingId} lead=${leadId}: professor=${professorStartAtRaw} lead=${leadStartAtRaw} (|diff|=${Math.round(Math.abs(professorStartAtMs - leadStartAtMs) / 60000)}min). Forçando lead = professor.`,
      );
      leadStartAtMs = professorStartAtMs;
    }

    const CRON_GRACE_MS = 2 * 60 * 1000;
    const CRON_LATE_RECOVERY_MS = 4 * 60 * 60 * 1000;
    const attendantFireMs =
      professorStartAtMs - EXPERIMENTAL_CLASS_ATTENDANT_START_REMINDER_MINUTES * 60_000;
    const attendantWindowEndMs = attendantFireMs + CRON_GRACE_MS;
    const attendantLateWindowEndMs = attendantFireMs + CRON_LATE_RECOVERY_MS;
    const studentFireMs = leadStartAtMs;
    const studentWindowEndMs = studentFireMs + CRON_GRACE_MS;
    const studentLateWindowEndMs = studentFireMs + CRON_LATE_RECOVERY_MS;
    const attendantDue =
      !cachedAttendantSent &&
      nowMs >= attendantFireMs &&
      nowMs <= attendantLateWindowEndMs;
    const registeredAttendantDue =
      !cachedRegisteredAttendantSent &&
      nowMs >= attendantFireMs &&
      nowMs <= attendantLateWindowEndMs;
    const studentDue =
      !cachedStudentSent &&
      nowMs >= studentFireMs &&
      nowMs <= studentLateWindowEndMs;
    if (process.env.NODE_ENV !== "production" || attendantDue || registeredAttendantDue || studentDue) {
      const profDate = new Date(professorStartAtMs);
      const studDate = new Date(studentFireMs);
      const fireProf = new Date(attendantFireMs);
      const fireWinEnd = new Date(attendantWindowEndMs);
      const fireWinLateEnd = new Date(attendantLateWindowEndMs);
      const studentWinEnd = new Date(studentWindowEndMs);
      const studentWinLateEnd = new Date(studentLateWindowEndMs);
      console.log(
        `[cron-exp-bookings] booking=${bookingId} lead=${leadId} now=${new Date(nowMs).toISOString()} profStart=${profDate.toISOString()} leadFire(student)=${studDate.toISOString()} profFire(H-5)=${fireProf.toISOString()} profWin=[${fireProf.toISOString()}~${fireWinEnd.toISOString()}|lateUntil=${fireWinLateEnd.toISOString()}] studentWin=[${studDate.toISOString()}~${studentWinEnd.toISOString()}|lateUntil=${studentWinLateEnd.toISOString()}] attendantDue=${String(attendantDue)} regAttDue=${String(registeredAttendantDue)} studentDue=${String(studentDue)} cachedSent(att/reg/stud)=${String(cachedAttendantSent)}/${String(cachedRegisteredAttendantSent)}/${String(cachedStudentSent)} source=${String((booking as any).source ?? "unknown")}`,
      );
    }

    let thisBookingAttendantOk = cachedAttendantSent;
    let thisBookingRegisteredAttendantOk = cachedRegisteredAttendantSent;
    let thisBookingStudentOk = cachedStudentSent;

    if (attendantDue && !cachedAttendantSent) {
      const assignedCronProfessorPhone = resolvedProfessor?.phone;
      if (assignedCronProfessorPhone) {
        try {
          await sendAtendimentoWhatsAppText({
            phone: assignedCronProfessorPhone,
            message: buildExperimentalClassAttendantStartReminderWhatsAppMessage(leadFullName, lessonLink),
          });

          await appendHistoryEvent({
            leadId,
            conversationId,
            eventType: "experimental_class_attendant_start_notification_sent",
            title: "Lembrete de inicio da aula experimental enviado ao atendente",
            details: {
              booking_id: bookingId,
              phone: assignedCronProfessorPhone,
              lesson_link: lessonLink,
              start_at: professorStartAtRaw,
            },
            actorType: "system",
          });
          await setBookingNotificationSentAt({
            bookingId,
            column: "attendant_start_notification_sent_at",
            nowIso,
          });
          sentCompositeKeys.add(`${leadId}|${professorStartAtRaw}|attendant`);
          attendantSent += 1;
          thisBookingAttendantOk = true;
        } catch (error) {
          attendantFailed += 1;
          console.error(
            `[cron-exp-bookings] falha ao enviar notificação professor ${assignedCronProfessorPhone}:`,
            error,
          );
          await appendHistoryEvent({
            leadId,
            conversationId,
            eventType: "experimental_class_attendant_start_notification_failed",
            title: "Falha ao enviar lembrete de inicio da aula experimental ao atendente",
            details: {
              booking_id: bookingId,
              phone: assignedCronProfessorPhone,
              lesson_link: lessonLink,
              start_at: professorStartAtRaw,
              error: error instanceof Error ? error.message : String(error),
            },
            actorType: "system",
          });
        }
      }
    }

    if (registeredAttendantDue && !cachedRegisteredAttendantSent) {
      try {
        await sendAtendimentoWhatsAppText({
          phone: EXPERIMENTAL_CLASS_REGISTERED_ATTENDANT_NOTIFICATION_PHONE,
          message: buildExperimentalClassRegisteredAttendantStartReminderWhatsAppMessage(leadFullName, lessonLink),
        });

        await appendHistoryEvent({
          leadId,
          conversationId,
          eventType: "experimental_class_registered_attendant_start_notification_sent",
          title: "Lembrete de inicio da aula experimental enviado ao atendente cadastrado",
          details: {
            booking_id: bookingId,
            phone: EXPERIMENTAL_CLASS_REGISTERED_ATTENDANT_NOTIFICATION_PHONE,
            lesson_link: lessonLink,
            start_at: professorStartAtRaw,
          },
          actorType: "system",
        });
        sentCompositeKeys.add(`${leadId}|${professorStartAtRaw}|registeredAttendant`);
        registeredAttendantSent += 1;
        thisBookingRegisteredAttendantOk = true;
      } catch (error) {
        registeredAttendantFailed += 1;
        console.error(
          `[cron-exp-bookings] falha ao enviar notificação atendente cadastrado ${EXPERIMENTAL_CLASS_REGISTERED_ATTENDANT_NOTIFICATION_PHONE}:`,
          error,
        );
        await appendHistoryEvent({
          leadId,
          conversationId,
          eventType: "experimental_class_registered_attendant_start_notification_failed",
          title: "Falha ao enviar lembrete de inicio da aula experimental ao atendente cadastrado",
          details: {
            booking_id: bookingId,
            phone: EXPERIMENTAL_CLASS_REGISTERED_ATTENDANT_NOTIFICATION_PHONE,
            lesson_link: lessonLink,
            start_at: professorStartAtRaw,
            error: error instanceof Error ? error.message : String(error),
          },
          actorType: "system",
        });
      }
    }

    if (studentDue && !cachedStudentSent) {
      if (!leadPhone) {
        missingStudentPhone += 1;
      } else {
        try {
          await sendAtendimentoWhatsAppText({
            phone: leadPhone,
            message: buildExperimentalClassStudentLessonReadyWhatsAppMessage(leadFirstName, lessonLink),
            admin,
            conversationId,
            allowNoInbound: true,
          });

          await appendHistoryEvent({
            leadId,
            conversationId,
            eventType: "experimental_class_student_start_notification_sent",
            title: "Link da aula experimental enviado ao aluno no inicio da aula",
            details: {
              booking_id: bookingId,
              phone: leadPhone,
              lesson_link: lessonLink,
              start_at: leadStartAtRaw,
            },
            actorType: "system",
          });
          await setBookingNotificationSentAt({
            bookingId,
            column: "student_start_notification_sent_at",
            nowIso,
          });
          sentCompositeKeys.add(`${leadId}|${professorStartAtRaw}|student`);
          sentCompositeKeys.add(`${leadId}|${leadStartAtRaw}|student`);
          studentSent += 1;
          thisBookingStudentOk = true;
        } catch (error) {
          studentFailed += 1;
          console.error(
            `[cron-exp-bookings] falha ao enviar notificação ALUNO ${leadPhone} (lead ${leadId}):`,
            error,
          );
          await appendHistoryEvent({
            leadId,
            conversationId,
            eventType: "experimental_class_student_start_notification_failed",
            title: "Falha ao enviar o link da aula experimental ao aluno no inicio da aula",
            details: {
              booking_id: bookingId,
              phone: leadPhone,
              lesson_link: lessonLink,
              start_at: leadStartAtRaw,
              error: error instanceof Error ? error.message : String(error),
            },
            actorType: "system",
          });
        }
      }
    }

    if (!cachedStudentSent || !cachedAttendantSent || !cachedRegisteredAttendantSent) {
      const leadPatch: Record<string, string> = { updated_at: nowIso };
      if (thisBookingStudentOk && !cachedStudentSent) {
        leadPatch.experimental_class_student_notification_sent_at = nowIso;
      }
      if (thisBookingAttendantOk && !cachedAttendantSent) {
        leadPatch.experimental_class_attendant_notification_sent_at = nowIso;
      }
      if (thisBookingRegisteredAttendantOk && !cachedRegisteredAttendantSent) {
        leadPatch.experimental_class_registered_attendant_notification_sent_at = nowIso;
      }
      if (Object.keys(leadPatch).length > 1) {
        try {
          let nextLeadPatch: Record<string, unknown> | null = { ...leadPatch };
          while (nextLeadPatch && Object.keys(nextLeadPatch).length > 1) {
            const { error } = await admin
              .from("atendimento_leads")
              .update(nextLeadPatch as any)
              .eq("id", leadId);
            if (!error) break;
            const code = String((error as any)?.code ?? "").trim();
            if (code === "42703" || extractUndefinedColumnName((error as any)?.message) !== null) {
              const stripped = stripUndefinedColumnFromPatch(nextLeadPatch, error);
              nextLeadPatch = stripped.next;
              continue;
            }
            break;
          }
        } catch (_leadPatchError) {
          void _leadPatchError;
        }
      }
    }

    if (
      (studentDue && !thisBookingStudentOk) ||
      (attendantDue && !thisBookingAttendantOk)
    ) {
      missingRequiredDestinations += 1;
    }
  }

  return {
    ok: true as const,
    skipped: false as const,
    checkedBookings: bookingRows.length,
    studentSent,
    studentFailed,
    attendantSent,
    attendantFailed,
    registeredAttendantSent,
    registeredAttendantFailed,
    missingLessonLink,
    missingProfessor,
    missingStudentPhone,
    missingRequiredDestinations,
  };
}

type RecurringGroupExperimentalGate = {
  released: boolean;
  blocked: boolean;
  pairId: string | null;
  latestClass: {
    id: string;
    professor_start_at: string;
    status: string | null;
    attendance_status: string | null;
    attendance_checked_at: string | null;
  } | null;
};

function isExperimentalGroupClassAttendanceReleased(groupClass: {
  status?: string | null;
  attendance_status?: string | null;
  attendance_checked_at?: string | null;
}) {
  const status = String(groupClass.status ?? "").trim().toLowerCase();
  const attendanceStatus = String(groupClass.attendance_status ?? "").trim().toLowerCase();
  const checkedAt = String(groupClass.attendance_checked_at ?? "").trim();
  return status === "completed" || attendanceStatus === "attended" || Boolean(checkedAt);
}

function buildRecurringGroupExperimentalGate(params: {
  pairId: string | null;
  latestClass:
    | {
        id: string;
        professor_start_at: string;
        status: string | null;
        attendance_status: string | null;
        attendance_checked_at: string | null;
      }
    | null;
  now: Date;
}): RecurringGroupExperimentalGate {
  const pairId = String(params.pairId ?? "").trim() || null;
  const latestClass = params.latestClass ?? null;
  return {
    released: true,
    blocked: false,
    pairId,
    latestClass,
  };
}

async function loadRecurringGroupExperimentalLatestClassesByPair(params: {
  admin: ReturnType<typeof createSupabaseAdminClient>;
  pairIds: string[];
  now: Date;
}) {
  const uniquePairIds = Array.from(
    new Set(params.pairIds.map((pairId) => String(pairId ?? "").trim()).filter(Boolean)),
  );
  const latestByPair = new Map<
    string,
    {
      id: string;
      professor_start_at: string;
      status: string | null;
      attendance_status: string | null;
      attendance_checked_at: string | null;
    }
  >();
  if (!uniquePairIds.length) return latestByPair;
  try {
    const { data: settingsRow } = await params.admin
      .from("app_settings")
      .select("value")
      .eq("key", EXPERIMENTAL_GROUP_CLASS_SETTINGS_KEY)
      .maybeSingle();
    const settings = normalizeExperimentalGroupClassSettings((settingsRow as any)?.value ?? null);
    if (!settings.slots.length) return latestByPair;
    const lookbackIso = new Date(
      params.now.getTime() - 120 * 24 * 60 * 60 * 1000,
    ).toISOString();
    let { data: groupClasses, error: groupClassesError } = await params.admin
      .from("atendimento_experimental_group_classes")
      .select(
        "id, professor_phone, professor_weekday, professor_time, professor_start_at, status, attendance_status, attendance_checked_at",
      )
      .gte("professor_start_at", lookbackIso)
      .order("professor_start_at", { ascending: false })
      .limit(400);
    if (groupClassesError && isExperimentalGroupClassAttendanceColumnsUnavailable(groupClassesError)) {
      const fallback = await params.admin
        .from("atendimento_experimental_group_classes")
        .select("id, professor_phone, professor_weekday, professor_time, professor_start_at, status")
        .gte("professor_start_at", lookbackIso)
        .order("professor_start_at", { ascending: false })
        .limit(400);
      groupClasses = (fallback.data as any[] | null) ?? null;
      groupClassesError = fallback.error;
    }
    if (groupClassesError || !Array.isArray(groupClasses)) {
      return latestByPair;
    }
    for (const row of groupClasses as any[]) {
      const pairId = resolveExperimentalGroupPairIdForClass({
        settings,
        groupClass: {
          professor_weekday: String(row?.professor_weekday ?? "").trim().toLowerCase() as any,
          professor_time: String(row?.professor_time ?? "").trim(),
          professor_phone: String(row?.professor_phone ?? "").trim() || null,
        },
      });
      if (!pairId || !uniquePairIds.includes(pairId) || latestByPair.has(pairId)) continue;
      latestByPair.set(pairId, {
        id: String(row?.id ?? "").trim(),
        professor_start_at: String(row?.professor_start_at ?? "").trim(),
        status: String(row?.status ?? "").trim() || null,
        attendance_status: String(row?.attendance_status ?? "").trim() || null,
        attendance_checked_at: String(row?.attendance_checked_at ?? "").trim() || null,
      });
    }
  } catch (_error) {
    void _error;
  }
  return latestByPair;
}

export async function getRecurringGroupExperimentalNotificationGate(params: {
  admin?: ReturnType<typeof createSupabaseAdminClient>;
  lead?: Record<string, unknown> | null;
  pairId?: string | null;
  now?: Date;
}): Promise<RecurringGroupExperimentalGate> {
  const admin = params.admin ?? createSupabaseAdminClient();
  const now = params.now ?? new Date();
  const pairId =
    String(params.pairId ?? (params.lead as any)?.recurring_class_group_pair_id ?? "").trim() ||
    null;
  if (!pairId) {
    return buildRecurringGroupExperimentalGate({
      pairId: null,
      latestClass: null,
      now,
    });
  }
  const latestByPair = await loadRecurringGroupExperimentalLatestClassesByPair({
    admin,
    pairIds: [pairId],
    now,
  });
  return buildRecurringGroupExperimentalGate({
    pairId,
    latestClass: latestByPair.get(pairId) ?? null,
    now,
  });
}

export async function sendRecurringClassStartNotifications(now = new Date()) {
  const admin = createSupabaseAdminClient();
  const nowIso = now.toISOString();
  const nowMs = now.getTime();
  const PROF_TZ = (
    process.env.EXPERIMENTAL_CLASS_PROFESSOR_TIME_ZONE ||
    process.env.ATENDIMENTO_PROFESSOR_TIME_ZONE ||
    ATENDIMENTO_PROFESSOR_TIME_ZONE
  ).trim();

  let rows: any[] = [];
  try {
    const { data, error } = await admin
      .from("atendimento_leads")
      .select("*")
      .not("recurring_class_weekday", "is", null);
    if (!error && Array.isArray(data)) rows = data as any[];
  } catch (_e) {
    rows = [];
  }

  if (rows.length > 0) {
    const paymentMetaByLeadId = await loadPaymentHistoryMetaByLeadIds(
      admin,
      rows.map((row) => String((row as any)?.id ?? "").trim()).filter(Boolean),
    );
    rows = rows.filter((row) => {
      if (!isLeadRecurringRegistrationConcluded(row)) return false;
      if (hasLeadConfirmedPaymentForRecurringNotifications(row)) return true;
      const leadId = String((row as any)?.id ?? "").trim();
      const historyMeta = paymentMetaByLeadId.get(leadId);
      return (
        String(historyMeta?.payment_status ?? "").trim().toLowerCase() === "confirmado" ||
        Boolean(String(historyMeta?.payment_confirmed_at ?? "").trim())
      );
    });
  }

  let studentSent = 0;
  let studentFailed = 0;
  let attendantSent = 0;
  let attendantFailed = 0;
  let missingStudentPhone = 0;
  let missingRecurringMeta = 0;
  let missingRequiredDestinations = 0;
  let blockedByExperimentalCompletion = 0;

  const validWeekdayKeys = new Set<string>(["mon", "tue", "wed", "thu", "fri", "sat", "sun"]);
  const recurringPairIds = Array.from(
    new Set(
      rows
        .map((row) => String((row as any)?.recurring_class_group_pair_id ?? "").trim())
        .filter(Boolean),
    ),
  );
  const recurringExperimentalLatestByPair =
    await loadRecurringGroupExperimentalLatestClassesByPair({
      admin,
      pairIds: recurringPairIds,
      now,
    });

  const recurringLeadIds = (rows as any[]).map((r: any) => String(r?.id ?? "")).filter(Boolean);
  const sentOccurrencesByLeadId = new Map<string, Set<string>>();
  const conversationIdByLeadId = new Map<string, string | null>();
  const normalizeRecurringNotificationEventTypeForDedup = (eventType: unknown) =>
    String(eventType ?? "").trim().replace(/_manual$/, "");
  if (recurringLeadIds.length > 0) {
    try {
      const { data: hist } = await admin
        .from("atendimento_history_events")
        .select("lead_id, event_type, details")
        .in("lead_id", recurringLeadIds)
        .in("event_type", [
          "recurring_class_attendant_start_notification_sent",
          "recurring_class_student_start_notification_sent",
          "recurring_class_attendant_start_notification_sent_manual",
          "recurring_class_student_start_notification_sent_manual",
        ])
        .order("created_at", { ascending: false })
        .limit(2000);
      if (Array.isArray(hist)) {
        for (const ev of hist as any[]) {
          const lid = String(ev?.lead_id ?? "").trim();
          const startIso = String((ev?.details ?? {})?.start_at ?? "").trim();
          const etype = normalizeRecurringNotificationEventTypeForDedup(ev?.event_type);
          if (!lid || !startIso) continue;
          const key = `${etype}|${startIso}`;
          const set = sentOccurrencesByLeadId.get(lid) ?? new Set<string>();
          set.add(key);
          sentOccurrencesByLeadId.set(lid, set);
        }
      }
    } catch (_e) {}
    try {
      const { data: convRows } = await admin
        .from("atendimento_conversations")
        .select("id, lead_id, created_at")
        .in("lead_id", recurringLeadIds)
        .order("created_at", { ascending: false });
      if (Array.isArray(convRows)) {
        for (const row of convRows as any[]) {
          const lid = String(row?.lead_id ?? "").trim();
          if (!lid) continue;
          if (conversationIdByLeadId.has(lid)) continue;
          const cid = String(row?.id ?? "").trim();
          conversationIdByLeadId.set(lid, cid || null);
        }
      }
    } catch (_e) {}
  }

  for (const row of rows as any[]) {
    const leadId = String(row?.id ?? "").trim();
    const userId = String(row?.user_id ?? "").trim();
    if (!leadId) continue;
    const recurringPairId = String(row?.recurring_class_group_pair_id ?? "").trim() || null;
    const recurringExperimentalGate = buildRecurringGroupExperimentalGate({
      pairId: recurringPairId,
      latestClass:
        recurringPairId ? (recurringExperimentalLatestByPair.get(recurringPairId) ?? null) : null,
      now,
    });
    if (recurringExperimentalGate.blocked) {
      blockedByExperimentalCompletion += 1;
      continue;
    }

    const weekdayRaw = String(row?.recurring_class_weekday ?? "").trim().toLowerCase();
    const professorTimeHHMM = /^\d{2}:\d{2}$/.test(String(row?.recurring_class_professor_time ?? ""))
      ? String(row?.recurring_class_professor_time ?? "").trim()
      : /^\d{2}:\d{2}$/.test(String(row?.recurring_class_lead_time ?? ""))
        ? String(row?.recurring_class_lead_time ?? "").trim()
        : "";
    const professorTz = String(row?.recurring_class_professor_timezone ?? "").trim() || PROF_TZ;
    const leadTz =
      resolveLeadTimeZoneFromRecord({
        lead: row as Record<string, unknown>,
        fallbackTimeZone:
          String(row?.recurring_class_lead_timezone ?? row?.timezone ?? "").trim() || professorTz,
      });
    const leadTimeHHMM = /^\d{2}:\d{2}$/.test(String(row?.recurring_class_lead_time ?? ""))
      ? String(row?.recurring_class_lead_time ?? "").trim()
      : professorTimeHHMM;

    if (!validWeekdayKeys.has(weekdayRaw) || !professorTimeHHMM) {
      missingRecurringMeta += 1;
      continue;
    }

    const occurrenceSearchFromDate = resolveRecurringOccurrenceSearchFromDate({
      now,
      firstClassAt: resolveRecurringDisplayAnchorIso({ lead: row, now }),
    });
    const occurrence = calculateCurrentOrNextRecurringOccurrence({
      weekday: weekdayRaw as RecurringWeekdayKey,
      professorTimeHHMM,
      professorTimeZone: professorTz,
      leadTimeZone: leadTz,
      leadTimeHHMM,
      fromDate: occurrenceSearchFromDate,
    });

    if (!occurrence) {
      missingRecurringMeta += 1;
      continue;
    }

    const leadPhone = String(row?.phone ?? "").trim();
    const leadFirstName = getLeadFirstName(row?.full_name);
    const leadFullName = getLeadFullName(row?.full_name);

    const resolvedRecurringProfessor = resolveRecurringClassAssignedProfessorPhone({
      flatAssignedPhone: String(row?.recurring_class_professor_phone ?? "").trim(),
      flatAssignedName: String(row?.recurring_class_professor_name ?? "").trim(),
    });

    const professorStartAtMs = new Date(occurrence.professorStartAt).getTime();
    const leadStartAtMs = new Date(
      occurrence.leadStartAt || occurrence.professorStartAt,
    ).getTime();

    if (!Number.isFinite(professorStartAtMs) || !Number.isFinite(leadStartAtMs)) continue;

    if (Math.abs(professorStartAtMs - leadStartAtMs) > 12 * 60 * 60 * 1000) {
      occurrence.leadStartAt = occurrence.professorStartAt;
    }

    const professorStartAtMsFinal = new Date(occurrence.professorStartAt).getTime();
    const leadStartAtMsFinal = new Date(occurrence.leadStartAt || occurrence.professorStartAt).getTime();
    if (!Number.isFinite(professorStartAtMsFinal) || !Number.isFinite(leadStartAtMsFinal)) continue;

    const existingSentSet = sentOccurrencesByLeadId.get(leadId) ?? new Set<string>();
    const thisProfessorOccurrenceKey = occurrence.professorStartAt;
    const studentOccurrenceAlreadySent = existingSentSet.has(
      `recurring_class_student_start_notification_sent|${thisProfessorOccurrenceKey}`,
    );
    const attendantOccurrenceAlreadySent = existingSentSet.has(
      `recurring_class_attendant_start_notification_sent|${thisProfessorOccurrenceKey}`,
    );

    const cachedStudentSent = studentOccurrenceAlreadySent;
    const cachedAttendantSent = attendantOccurrenceAlreadySent;

    const RECURRING_CRON_GRACE_MS = 2 * 60 * 1000;
    const RECURRING_CRON_LATE_RECOVERY_MS = 4 * 60 * 60 * 1000;
    const attendantFireMs =
      professorStartAtMsFinal - RECURRING_CLASS_ATTENDANT_START_REMINDER_MINUTES * 60_000;
    const attendantWindowEndMs = attendantFireMs + RECURRING_CRON_GRACE_MS;
    const attendantLateWindowEndMs = attendantFireMs + RECURRING_CRON_LATE_RECOVERY_MS;
    const studentFireMs = leadStartAtMsFinal;
    const studentWindowEndMs = studentFireMs + RECURRING_CRON_GRACE_MS;
    const studentLateWindowEndMs = studentFireMs + RECURRING_CRON_LATE_RECOVERY_MS;
    const attendantDue =
      !cachedAttendantSent &&
      nowMs >= attendantFireMs &&
      nowMs <= attendantLateWindowEndMs;
    const studentDue =
      !cachedStudentSent &&
      nowMs >= studentFireMs &&
      nowMs <= studentLateWindowEndMs;
    if (process.env.NODE_ENV !== "production" || attendantDue || studentDue) {
      const profDate = new Date(professorStartAtMsFinal);
      const studDate = new Date(studentFireMs);
      const fireProf = new Date(attendantFireMs);
      const fireWinEnd = new Date(attendantWindowEndMs);
      const fireWinLateEnd = new Date(attendantLateWindowEndMs);
      const studentWinEnd = new Date(studentWindowEndMs);
      const studentWinLateEnd = new Date(studentLateWindowEndMs);
      console.log(
        `[cron-recurring-class] lead=${leadId} now=${new Date(nowMs).toISOString()} profStart=${profDate.toISOString()} leadFire(student)=${studDate.toISOString()} profFire(H-5)=${fireProf.toISOString()} profWin=[${fireProf.toISOString()}~${fireWinEnd.toISOString()}|lateUntil=${fireWinLateEnd.toISOString()}] studentWin=[${studDate.toISOString()}~${studentWinEnd.toISOString()}|lateUntil=${studentWinLateEnd.toISOString()}] professorDue=${String(attendantDue)} studentDue=${String(studentDue)} cachedSent(prof/stud)=${String(cachedAttendantSent)}/${String(cachedStudentSent)} weekday=${weekdayRaw} profTime=${professorTimeHHMM}`,
      );
    }

    const weekdayLabel =
      (RECURRING_WEEKDAY_LABELS_PT_BR as Record<string, string>)[weekdayRaw] ??
      weekdayRaw.toUpperCase();

    let thisLeadAttendantOk = cachedAttendantSent;
    let thisLeadStudentOk = cachedStudentSent;

    if (attendantDue && !cachedAttendantSent) {
      const assignedRecurringProfessorPhone = resolvedRecurringProfessor?.phone || EXPERIMENTAL_CLASS_ATTENDANT_NOTIFICATION_PHONE;
      try {
        await sendAtendimentoWhatsAppText({
          phone: assignedRecurringProfessorPhone,
          message: buildRecurringClassAttendantStartReminderWhatsAppMessage(leadFullName),
        });
        try {
          await admin
            .from("atendimento_leads")
            .update({
              recurring_class_attendant_start_notification_sent_at: nowIso,
              updated_at: nowIso,
            } as any)
            .eq("id", leadId);
        } catch (_colErr) {}
        void userId;
        await appendHistoryEvent({
          leadId,
          conversationId: null,
          eventType: "recurring_class_attendant_start_notification_sent",
          title: "Lembrete de inicio da aula recorrente enviado ao professor",
          details: {
            phone: assignedRecurringProfessorPhone,
            start_at: occurrence.professorStartAt,
            weekday: weekdayRaw,
            professor_time: professorTimeHHMM,
            source: "cron_recurring_class",
            resolved_recurring_professor: resolvedRecurringProfessor
              ? `${resolvedRecurringProfessor.name} (${resolvedRecurringProfessor.phone})`
              : null,
          },
          actorType: "system",
        });
        attendantSent += 1;
        thisLeadAttendantOk = true;
      } catch (error) {
        attendantFailed += 1;
        await appendHistoryEvent({
          leadId,
          conversationId: null,
          eventType: "recurring_class_attendant_start_notification_failed",
          title: "Falha ao enviar lembrete de inicio da aula recorrente ao professor",
          details: {
            phone: assignedRecurringProfessorPhone,
            start_at: occurrence.professorStartAt,
            error: error instanceof Error ? error.message : String(error),
          },
          actorType: "system",
        });
      }
    }

    if (studentDue && !cachedStudentSent) {
      if (!leadPhone) {
        missingStudentPhone += 1;
      } else {
        try {
          await sendAtendimentoWhatsAppText({
            phone: leadPhone,
            message: buildRecurringClassStudentLessonReadyWhatsAppMessage(leadFirstName),
            admin,
            conversationId: conversationIdByLeadId.get(leadId) ?? null,
            allowNoInbound: true,
          });
          try {
            await admin
              .from("atendimento_leads")
              .update({
                recurring_class_student_start_notification_sent_at: nowIso,
                updated_at: nowIso,
              } as any)
              .eq("id", leadId);
          } catch (_colErr) {}
          await appendHistoryEvent({
            leadId,
            conversationId: null,
            eventType: "recurring_class_student_start_notification_sent",
            title: "Notificação de aula recorrente enviada ao aluno no inicio da aula",
            details: {
              phone: leadPhone,
              start_at: occurrence.leadStartAt || occurrence.professorStartAt,
              weekday: weekdayRaw,
              professor_time: professorTimeHHMM,
              source: "cron_recurring_class",
            },
            actorType: "system",
          });
          studentSent += 1;
          thisLeadStudentOk = true;
        } catch (error) {
          studentFailed += 1;
          await appendHistoryEvent({
            leadId,
            conversationId: null,
            eventType: "recurring_class_student_start_notification_failed",
            title: "Falha ao enviar notificação da aula recorrente ao aluno",
            details: {
              phone: leadPhone,
              start_at: occurrence.leadStartAt || occurrence.professorStartAt,
              error: error instanceof Error ? error.message : String(error),
            },
            actorType: "system",
          });
        }
      }
    }

    if (
      (studentDue && !thisLeadStudentOk) ||
      (attendantDue && !thisLeadAttendantOk)
    ) {
      missingRequiredDestinations += 1;
    }
  }

  return {
    ok: true as const,
    ranAt: nowIso,
    skipped: false as const,
    checkedLeads: rows.length,
    studentSent,
    studentFailed,
    attendantSent,
    attendantFailed,
    missingStudentPhone,
    missingRecurringMeta,
    blockedByExperimentalCompletion,
    missingRequiredDestinations,
  };
}

export async function requireAtendimentoUser() {
  const supabase = await createSupabaseServerClient({ canSetCookies: true });
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user?.id || !isAtendimentoEmail(user.email)) {
    return { ok: false as const, supabase, user: null };
  }
  return { ok: true as const, supabase, user };
}

export async function requireAuthenticatedAtendimentoParticipant() {
  const supabase = await createSupabaseServerClient({ canSetCookies: true });
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user?.id) {
    return { ok: false as const, supabase, user: null, profile: null };
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("nome, email, created_at, access_scope")
    .eq("user_id", user.id)
    .maybeSingle();

  const accessScope = normalizeAccessScope((profile as any)?.access_scope);
  if (!isAtendimentoOnlyAccessScope(accessScope)) {
    return { ok: false as const, supabase, user: null, profile: null };
  }

  return {
    ok: true as const,
    supabase,
    user,
    profile: {
      nome: String((profile as any)?.nome ?? "").trim() || null,
      email: String((profile as any)?.email ?? user.email ?? "").trim().toLowerCase() || null,
      created_at: String((profile as any)?.created_at ?? "").trim() || null,
      access_scope: accessScope,
    },
  };
}

export async function ensureAtendimentoPublicLink(origin?: string) {
  const admin = createSupabaseAdminClient();
  const { data: existing } = await admin
    .from("atendimento_public_links")
    .select("id, slug, label, active, assigned_user_email")
    .eq("slug", ATENDIMENTO_PUBLIC_LINK_SLUG)
    .maybeSingle();

  if (existing?.id) {
    return {
      ...(existing as any),
      public_url: origin ? buildAtendimentoPublicUrl(origin) : null,
    };
  }

  const { data } = await admin
    .from("atendimento_public_links")
    .insert({
      slug: ATENDIMENTO_PUBLIC_LINK_SLUG,
      label: "Link principal de atendimento",
      active: true,
      assigned_user_email: ATENDIMENTO_EMAIL,
    })
    .select("id, slug, label, active, assigned_user_email")
    .maybeSingle();

  return {
    ...(data as any),
    public_url: origin ? buildAtendimentoPublicUrl(origin) : null,
  };
}

export async function createPublicLeadSession(params: { origin?: string | null; slug?: string | null }) {
  const admin = createSupabaseAdminClient();
  const publicLink = await ensureAtendimentoPublicLink(params.origin || undefined);
  const publicSlug = String(params.slug ?? "").trim() || String(publicLink.slug ?? "");
  if (!publicSlug || publicSlug !== ATENDIMENTO_PUBLIC_LINK_SLUG) {
    throw new Error("Link de atendimento inválido.");
  }

  const { data: lead } = await admin
    .from("atendimento_leads")
    .insert({
      origin: "link_publico_atendimento",
      status: "novo_lead",
      funnel_stage: "novo_lead",
      assigned_user_email: ATENDIMENTO_EMAIL,
      unread_count: 0,
      is_new_for_attendant: true,
    })
    .select("*")
    .maybeSingle();

  if (!lead?.id) {
    throw new Error("Não foi possível criar o lead.");
  }

  const { data: conversation } = await admin
    .from("atendimento_conversations")
    .insert({
      lead_id: String(lead.id),
      public_link_id: String(publicLink.id ?? ""),
      channel: "web",
      public_slug: makeConversationSessionSlug(),
      bot_enabled: true,
    })
    .select("*")
    .maybeSingle();

  if (!conversation?.id) {
    throw new Error("Não foi possível criar a conversa.");
  }

  return {
    lead,
    conversation,
    publicLink: {
      slug: String(publicLink.slug ?? ATENDIMENTO_PUBLIC_LINK_SLUG),
      public_url: publicLink.public_url,
    },
  };
}

async function findExistingLeadForAuthenticatedUser(params: {
  userId: string;
  email: string | null;
}) {
  const admin = createSupabaseAdminClient();

  const { data: byUser } = await admin
    .from("atendimento_leads")
    .select("*")
    .eq("auth_user_id", params.userId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (byUser?.id) return byUser;

  if (!params.email) return null;

  const { data: byEmail } = await admin
    .from("atendimento_leads")
    .select("*")
    .ilike("email", params.email)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!byEmail?.id) return null;

  await admin
    .from("atendimento_leads")
    .update({
      auth_user_id: params.userId,
      email: params.email,
      updated_at: new Date().toISOString(),
    })
    .eq("id", String(byEmail.id));

  return {
    ...byEmail,
    auth_user_id: params.userId,
    email: params.email,
  };
}

export async function ensureAtendimentoLeadForAuthenticatedUser(params: {
  userId: string;
  email?: string | null;
  name?: string | null;
}) {
  const admin = createSupabaseAdminClient();
  const normalizedEmail = String(params.email ?? "").trim().toLowerCase() || null;
  const normalizedName = String(params.name ?? "").trim() || null;
  let lead = await findExistingLeadForAuthenticatedUser({
    userId: params.userId,
    email: normalizedEmail,
  });

  if (!lead?.id) {
    const { data: createdLead } = await admin
      .from("atendimento_leads")
      .insert({
        auth_user_id: params.userId,
        full_name: normalizedName,
        email: normalizedEmail,
        origin: "link_publico_atendimento",
        status: "novo_lead",
        funnel_stage: "novo_lead",
        assigned_user_email: ATENDIMENTO_EMAIL,
        unread_count: 0,
        is_new_for_attendant: true,
      })
      .select("*")
      .maybeSingle();

    lead = createdLead;
  } else {
    const nextLeadPatch: Record<string, unknown> = {
      auth_user_id: params.userId,
      updated_at: new Date().toISOString(),
    };
    if (normalizedEmail && !String((lead as any)?.email ?? "").trim()) nextLeadPatch.email = normalizedEmail;
    if (normalizedName && !String((lead as any)?.full_name ?? "").trim()) nextLeadPatch.full_name = normalizedName;

    const shouldUpdateLead = Object.keys(nextLeadPatch).some((key) => key !== "updated_at");
    if (shouldUpdateLead) {
      const { data: refreshedLead } = await admin
        .from("atendimento_leads")
        .update(nextLeadPatch)
        .eq("id", String((lead as any).id))
        .select("*")
        .maybeSingle();
      if (refreshedLead?.id) lead = refreshedLead;
    }
  }

  if (!lead?.id) {
    throw new Error("Não foi possível preparar o seu atendimento.");
  }

  return lead;
}

export async function createAuthenticatedLeadSession(params: {
  userId: string;
  email?: string | null;
  name?: string | null;
  origin?: string | null;
  slug?: string | null;
}) {
  const admin = createSupabaseAdminClient();
  const publicLink = await ensureAtendimentoPublicLink(params.origin || undefined);
  const publicSlug = String(params.slug ?? "").trim() || String(publicLink.slug ?? "");
  if (!publicSlug || publicSlug !== ATENDIMENTO_PUBLIC_LINK_SLUG) {
    throw new Error("Link de atendimento inválido.");
  }

  const lead = await ensureAtendimentoLeadForAuthenticatedUser({
    userId: params.userId,
    email: params.email,
    name: params.name,
  });

  const { data: existingConversation } = await admin
    .from("atendimento_conversations")
    .select("*")
    .eq("lead_id", String(lead.id))
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();

  let conversation = existingConversation;
  if (!conversation?.id) {
    const { data: createdConversation } = await admin
      .from("atendimento_conversations")
      .insert({
        lead_id: String(lead.id),
        public_link_id: String(publicLink.id ?? ""),
        channel: "web",
        public_slug: makeConversationSessionSlug(),
        bot_enabled: true,
      })
      .select("*")
      .maybeSingle();
    conversation = createdConversation;
  }

  if (!conversation?.id) {
    throw new Error("Não foi possível preparar a sua conversa.");
  }

  return {
    lead,
    conversation,
    publicLink: {
      slug: String(publicLink.slug ?? ATENDIMENTO_PUBLIC_LINK_SLUG),
      public_url: publicLink.public_url,
    },
  };
}

export async function ensureInitialBotConversationFlow(params: {
  leadId: string;
  conversationId: string;
}) {
  const INITIAL_BOT_TYPING_DELAY_MS = 1500;
  const admin = createSupabaseAdminClient();
  const { data: lead } = await admin
    .from("atendimento_leads")
    .select("full_name")
    .eq("id", params.leadId)
    .maybeSingle();
  const { count: leadCount, error: leadCountError } = await admin
    .from("atendimento_messages")
    .select("id", { count: "exact", head: true })
    .eq("conversation_id", params.conversationId)
    .eq("sender_role", "lead");

  if (leadCountError) {
    throw new Error(leadCountError.message || "Falha ao verificar mensagens do lead.");
  }
  if (Number(leadCount ?? 0) > 0) {
    return false;
  }

  const { count: botCount, error: botCountError } = await admin
    .from("atendimento_messages")
    .select("id", { count: "exact", head: true })
    .eq("conversation_id", params.conversationId)
    .eq("sender_role", "bot");

  if (botCountError) {
    throw new Error(botCountError.message || "Falha ao verificar mensagens iniciais.");
  }

  const initialMessages = initialBotMessages({
    userName: String((lead as any)?.full_name ?? "").trim() || null,
  });
  const botCountNum = Number(botCount ?? 0);
  const normalizedInitialMessages = initialMessages.map((m) => String(m ?? "").trim()).filter(Boolean);
  const { data: existingInitialBotMessages, error: existingInitialBotMessagesError } = await admin
    .from("atendimento_messages")
    .select("id, content_text, created_at")
    .eq("conversation_id", params.conversationId)
    .eq("sender_role", "bot")
    .in("content_text", normalizedInitialMessages);

  if (existingInitialBotMessagesError) {
    throw new Error(existingInitialBotMessagesError.message || "Falha ao verificar mensagens iniciais.");
  }

  const sentInitialSet = new Set(
    (existingInitialBotMessages ?? [])
      .map((row: any) => String(row?.content_text ?? "").trim())
      .filter(Boolean),
  );

  const duplicateInitialIdsToDelete: string[] = [];
  const byContent = new Map<string, Array<{ id: string; createdAt: string }>>();
  for (const row of existingInitialBotMessages ?? []) {
    const content = String((row as any)?.content_text ?? "").trim();
    const id = String((row as any)?.id ?? "").trim();
    const createdAt = String((row as any)?.created_at ?? "").trim();
    if (!content || !id) continue;
    const next = byContent.get(content) ?? [];
    next.push({ id, createdAt });
    byContent.set(content, next);
  }
  for (const items of byContent.values()) {
    items.sort((a, b) => {
      if (a.createdAt !== b.createdAt) return a.createdAt.localeCompare(b.createdAt);
      return a.id.localeCompare(b.id);
    });
    for (const extra of items.slice(1)) {
      duplicateInitialIdsToDelete.push(extra.id);
    }
  }

  if (duplicateInitialIdsToDelete.length > 0) {
    await admin.from("atendimento_messages").delete().in("id", duplicateInitialIdsToDelete);
  }
  const nextIndex = normalizedInitialMessages.findIndex((message) => !sentInitialSet.has(message));
  const nextContentRaw = nextIndex >= 0 ? normalizedInitialMessages[nextIndex] : "";
  if (nextIndex < 0) {
    return false;
  }

  await new Promise((resolve) => setTimeout(resolve, INITIAL_BOT_TYPING_DELAY_MS));
  const nowIso = new Date().toISOString();
  const nextContent = String(nextContentRaw ?? "").trim();
  if (!nextContent) return false;

  const { data: existingBotMessage } = await admin
    .from("atendimento_messages")
    .select("id")
    .eq("conversation_id", params.conversationId)
    .eq("sender_role", "bot")
    .eq("content_text", nextContent)
    .limit(1)
    .maybeSingle();

  if (existingBotMessage?.id) {
    await syncConversationPreview({
      conversationId: params.conversationId,
      contentText: nextContent,
      createdAt: nowIso,
    });
    return false;
  }

  const { data: inserted, error: insertError } = await admin
    .from("atendimento_messages")
    .insert({
      id: buildDeterministicInitialBotMessageId(params.conversationId, nextContent),
      conversation_id: params.conversationId,
      sender_role: "bot",
      content_text: nextContent,
      media_type: "text",
      status: "lida",
      sent_at: nowIso,
      delivered_at: nowIso,
      read_at: nowIso,
    })
    .select("content_text")
    .maybeSingle();

  if (insertError) {
    const code = String((insertError as any)?.code ?? "").trim();
    if (code !== "23505") {
      throw new Error(insertError.message || "Falha ao iniciar fluxo do bot.");
    }
  }

  const { data: duplicatedCurrentMessageRows } = await admin
    .from("atendimento_messages")
    .select("id, created_at")
    .eq("conversation_id", params.conversationId)
    .eq("sender_role", "bot")
    .eq("content_text", nextContent);

  const duplicateCurrentMessageIdsToDelete = (duplicatedCurrentMessageRows ?? [])
    .map((row: any) => ({
      id: String(row?.id ?? "").trim(),
      createdAt: String(row?.created_at ?? "").trim(),
    }))
    .filter((row) => row.id)
    .sort((a, b) => {
      if (a.createdAt !== b.createdAt) return a.createdAt.localeCompare(b.createdAt);
      return a.id.localeCompare(b.id);
    })
    .slice(1)
    .map((row) => row.id);

  if (duplicateCurrentMessageIdsToDelete.length > 0) {
    await admin.from("atendimento_messages").delete().in("id", duplicateCurrentMessageIdsToDelete);
  }

  if (nextIndex + 1 >= normalizedInitialMessages.length) {
    await admin
      .from("atendimento_leads")
      .update({
        status: "em_atendimento",
        funnel_stage: "aula_experimental_convidada",
        last_interaction_at: nowIso,
        updated_at: nowIso,
      })
      .eq("id", params.leadId);

    await appendHistoryEvent({
      leadId: params.leadId,
      conversationId: params.conversationId,
      eventType: "stage_changed",
      title: "Fluxo inicial do bot iniciado",
      details: { funnel_stage: "aula_experimental_convidada" },
      actorType: "bot",
    });
  }

  await syncConversationPreview({
    conversationId: params.conversationId,
    contentText: String(inserted?.content_text ?? nextContent),
    createdAt: nowIso,
  });

  return true;
}

export async function syncConversationPreview(params: {
  conversationId: string;
  contentText?: string | null;
  createdAt?: string | null;
}) {
  const admin = createSupabaseAdminClient();
  await admin
    .from("atendimento_conversations")
    .update({
      last_message_preview: summarizePreview(params.contentText ?? ""),
      last_message_at: params.createdAt ?? new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq("id", params.conversationId);
}

export async function appendHistoryEvent(params: {
  leadId: string;
  conversationId?: string | null;
  eventType: string;
  title: string;
  details?: Record<string, unknown> | null;
  actorType: "bot" | "lead" | "attendant" | "system" | "student";
  actorEmail?: string | null;
}) {
  const admin = createSupabaseAdminClient();
  await admin.from("atendimento_history_events").insert({
    lead_id: params.leadId,
    conversation_id: params.conversationId ?? null,
    event_type: params.eventType,
    title: params.title,
    details: params.details ?? null,
    actor_type: params.actorType,
    actor_email: params.actorEmail ?? null,
  });
}

const REGISTERED_ATTENDANT_EXPERIMENTAL_LEAD_NOTICE_EVENT_TYPE =
  "registered_attendant_experimental_lead_first_pending_daytime_notice_sent";

export async function maybeNotifyRegisteredAttendantAboutNewExperimentalLeadPendingDayTime(params: {
  leadId: string;
  leadName: string | null | undefined;
  conversationId?: string | null;
}) {
  try {
    const admin = createSupabaseAdminClient();
    const { count: already } = await admin
      .from("atendimento_history_events")
      .select("id", { count: "exact", head: true })
      .eq("lead_id", params.leadId)
      .eq("event_type", REGISTERED_ATTENDANT_EXPERIMENTAL_LEAD_NOTICE_EVENT_TYPE);
    if (already && already > 0) return { ok: true, deduped: true };
    const message = buildExperimentalClassRegisteredAttendantWhatsAppMessage(
      String(params.leadName ?? "").trim(),
    );
    await sendAtendimentoWhatsAppText({
      phone: EXPERIMENTAL_CLASS_REGISTERED_ATTENDANT_NOTIFICATION_PHONE,
      message,
    });
    await appendHistoryEvent({
      leadId: params.leadId,
      conversationId: params.conversationId ?? null,
      eventType: REGISTERED_ATTENDANT_EXPERIMENTAL_LEAD_NOTICE_EVENT_TYPE,
      title:
        "Atendente cadastrado avisado sobre novo interessado em aula experimental (Falta dia e horário)",
      details: { phone: EXPERIMENTAL_CLASS_REGISTERED_ATTENDANT_NOTIFICATION_PHONE },
      actorType: "system",
    });
    return { ok: true, sent: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

const REGISTERED_ATTENDANT_EXPERIMENTAL_GROUP_INTEREST_EVENT_TYPE =
  "registered_attendant_experimental_group_interest_notice_sent";

export async function maybeNotifyRegisteredAttendantAboutExperimentalGroupInterest(params: {
  leadId: string;
  leadName: string | null | undefined;
  conversationId?: string | null;
}) {
  try {
    const admin = createSupabaseAdminClient();
    const { count: already } = await admin
      .from("atendimento_history_events")
      .select("id", { count: "exact", head: true })
      .eq("lead_id", params.leadId)
      .eq("event_type", REGISTERED_ATTENDANT_EXPERIMENTAL_GROUP_INTEREST_EVENT_TYPE);
    if (already && already > 0) return { ok: true, deduped: true };

    const safeName =
      String(params.leadName ?? "").trim().replace(/\s+/g, " ") || "Aluno";
    const message = `📢 ${safeName} tem interesse em uma aula experimental em grupo.`;
    await sendAtendimentoWhatsAppText({
      phone: EXPERIMENTAL_CLASS_REGISTERED_ATTENDANT_NOTIFICATION_PHONE,
      message,
    });
    await appendHistoryEvent({
      leadId: params.leadId,
      conversationId: params.conversationId ?? null,
      eventType: REGISTERED_ATTENDANT_EXPERIMENTAL_GROUP_INTEREST_EVENT_TYPE,
      title: "Atendente avisado sobre interesse em aula experimental em grupo",
      details: {
        phone: EXPERIMENTAL_CLASS_REGISTERED_ATTENDANT_NOTIFICATION_PHONE,
      },
      actorType: "system",
    });
    return { ok: true, sent: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

const REGISTERED_ATTENDANT_EXPERIMENTAL_LEAD_SCHEDULED_NOTICE_EVENT_TYPE =
  "registered_attendant_experimental_lead_scheduled_notice_sent";

export async function maybeNotifyRegisteredAttendantAboutExperimentalClassScheduled(params: {
  leadId: string;
  leadName: string | null | undefined;
  conversationId?: string | null;
}) {
  try {
    const admin = createSupabaseAdminClient();
    const { count: already } = await admin
      .from("atendimento_history_events")
      .select("id", { count: "exact", head: true })
      .eq("lead_id", params.leadId)
      .eq("event_type", REGISTERED_ATTENDANT_EXPERIMENTAL_LEAD_SCHEDULED_NOTICE_EVENT_TYPE);
    if (already && already > 0) return { ok: true, deduped: true };

    const { data: leadRow } = await admin
      .from("atendimento_leads")
      .select(
        "id, full_name, funnel_stage, experimental_class_status, experimental_class_lead_date, experimental_class_lead_time, experimental_class_professor_date, experimental_class_professor_time, experimental_class_booking_id",
      )
      .eq("id", params.leadId)
      .limit(1)
      .maybeSingle();
    const fs = String((leadRow as any)?.funnel_stage ?? "").trim().toLowerCase();
    const es = String((leadRow as any)?.experimental_class_status ?? "").trim().toLowerCase();
    const hasLd = Boolean(String((leadRow as any)?.experimental_class_lead_date ?? "").trim());
    const hasLt = Boolean(String((leadRow as any)?.experimental_class_lead_time ?? "").trim());
    const hasPd = Boolean(String((leadRow as any)?.experimental_class_professor_date ?? "").trim());
    const hasPt = Boolean(String((leadRow as any)?.experimental_class_professor_time ?? "").trim());
    const hasBooking = Boolean(String((leadRow as any)?.experimental_class_booking_id ?? "").trim());
    const isFunnelAgendada =
      fs === "aula_experimental_agendada" ||
      fs === "aula_experimental_realizada" ||
      fs === "aula_experimental_cancelada";
    const isStatusScheduledLike =
      es === "scheduled" ||
      es === "booked" ||
      es === "time_selected" ||
      es === "date_selected_link_sent" ||
      es === "completed" ||
      es === "cancelled";
    const hasBothDates = (hasLd && hasLt) || (hasPd && hasPt);
    const isActuallyScheduled = Boolean(isFunnelAgendada || isStatusScheduledLike || (hasBothDates && hasBooking));
    if (!isActuallyScheduled) {
      return { ok: true, skipped: true, reason: "lead ainda falta dia e horario" };
    }

    const firstName =
      String(params.leadName ?? (leadRow as any)?.full_name ?? "").trim().split(/\s+/)[0] ||
      "o interessado";
    const message = buildExperimentalClassRegisteredAttendantWhatsAppMessage(firstName);
    await sendAtendimentoWhatsAppText({
      phone: EXPERIMENTAL_CLASS_REGISTERED_ATTENDANT_NOTIFICATION_PHONE,
      message,
    });
    await appendHistoryEvent({
      leadId: params.leadId,
      conversationId: params.conversationId ?? null,
      eventType: REGISTERED_ATTENDANT_EXPERIMENTAL_LEAD_SCHEDULED_NOTICE_EVENT_TYPE,
      title:
        "Atendente cadastrado avisado sobre aula experimental AGENDADA (saiu de Falta dia e horário)",
      details: {
        phone: EXPERIMENTAL_CLASS_REGISTERED_ATTENDANT_NOTIFICATION_PHONE,
        funnel_stage: fs || null,
        experimental_class_status: es || null,
        has_lead_date: hasLd,
        has_lead_time: hasLt,
        has_professor_date: hasPd,
        has_professor_time: hasPt,
        has_booking_id: hasBooking,
      },
      actorType: "system",
    });
    return { ok: true, sent: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

const EXPERIMENTAL_CLASS_STUDENT_CONFIRMATION_NOTICE_EVENT_TYPE =
  "experimental_class_student_confirmation_whatsapp_sent";

export async function maybeSendExperimentalClassConfirmationToStudent(params: {
  leadId: string;
  leadName?: string | null;
  conversationId?: string | null;
}) {
  try {
    const admin = createSupabaseAdminClient();
    const { count: already } = await admin
      .from("atendimento_history_events")
      .select("id", { count: "exact", head: true })
      .eq("lead_id", params.leadId)
      .eq("event_type", EXPERIMENTAL_CLASS_STUDENT_CONFIRMATION_NOTICE_EVENT_TYPE);
    if (already && already > 0) return { ok: true, deduped: true };

    const { data: leadRow } = await admin
      .from("atendimento_leads")
      .select(
        "id, full_name, phone, funnel_stage, experimental_class_status, experimental_class_lead_date, experimental_class_lead_time, experimental_class_professor_date, experimental_class_professor_time, experimental_class_booking_id",
      )
      .eq("id", params.leadId)
      .limit(1)
      .maybeSingle();

    if (!leadRow) return { ok: true, skipped: true, reason: "lead nao encontrado" };

    const leadPhone = String((leadRow as any)?.phone ?? "").trim();
    if (!leadPhone) return { ok: true, skipped: true, reason: "lead sem telefone" };

    const fs = String((leadRow as any)?.funnel_stage ?? "").trim().toLowerCase();
    const es = String((leadRow as any)?.experimental_class_status ?? "").trim().toLowerCase();
    const hasLd = Boolean(String((leadRow as any)?.experimental_class_lead_date ?? "").trim());
    const hasLt = Boolean(String((leadRow as any)?.experimental_class_lead_time ?? "").trim());
    const hasPd = Boolean(String((leadRow as any)?.experimental_class_professor_date ?? "").trim());
    const hasPt = Boolean(String((leadRow as any)?.experimental_class_professor_time ?? "").trim());
    const hasBooking = Boolean(String((leadRow as any)?.experimental_class_booking_id ?? "").trim());
    const isFunnelAgendada =
      fs === "aula_experimental_agendada" ||
      fs === "aula_experimental_realizada" ||
      fs === "aula_experimental_cancelada";
    const isStatusScheduledLike =
      es === "scheduled" ||
      es === "booked" ||
      es === "time_selected" ||
      es === "date_selected_link_sent" ||
      es === "completed" ||
      es === "cancelled";
    const hasBothDates = (hasLd && hasLt) || (hasPd && hasPt);
    const isActuallyScheduled = Boolean(isFunnelAgendada || isStatusScheduledLike || (hasBothDates && hasBooking));
    if (!isActuallyScheduled) {
      return { ok: true, skipped: true, reason: "lead ainda falta dia e horario" };
    }

    const fullName =
      String(params.leadName ?? (leadRow as any)?.full_name ?? "").trim() || "Aluno(a)";
    const messages = buildExperimentalClassStudentWhatsAppMessages(fullName);

    const combinedMessage = messages.filter(Boolean).join("\n\n");
    try {
      await sendAtendimentoWhatsAppText({ phone: leadPhone, message: combinedMessage, allowNoInbound: true });
    } catch (e) {
      await appendHistoryEvent({
        leadId: params.leadId,
        conversationId: params.conversationId ?? null,
        eventType: "experimental_class_student_confirmation_whatsapp_failed",
        title: "Falha ao enviar confirmacao de aula experimental ao aluno",
        details: {
          phone: leadPhone,
          error: e instanceof Error ? e.message : String(e),
          funnel_stage: fs || null,
          experimental_class_status: es || null,
        },
        actorType: "system",
      });
      return {
        ok: false,
        error: `mensagem confirmacao falhou: ${e instanceof Error ? e.message : String(e)}`,
      };
    }

    await appendHistoryEvent({
      leadId: params.leadId,
      conversationId: params.conversationId ?? null,
      eventType: EXPERIMENTAL_CLASS_STUDENT_CONFIRMATION_NOTICE_EVENT_TYPE,
      title: "Confirmacao de aula experimental AGENDADA enviada ao aluno (saiu de Falta dia e horario)",
      details: {
        phone: leadPhone,
        messages_count: messages.length,
        funnel_stage: fs || null,
        experimental_class_status: es || null,
        has_lead_date: hasLd,
        has_lead_time: hasLt,
        has_professor_date: hasPd,
        has_professor_time: hasPt,
        has_booking_id: hasBooking,
      },
      actorType: "system",
    });
    return { ok: true, sent: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function upsertAtendimentoPresenceSession(params: {
  sessionId: string;
  conversationId: string;
  leadId: string;
  publicSlug: string;
}) {
  const admin = createSupabaseAdminClient();
  const nowIso = new Date().toISOString();

  await admin.from("atendimento_presence_sessions").upsert(
    {
      id: params.sessionId,
      conversation_id: params.conversationId,
      lead_id: params.leadId,
      public_slug: params.publicSlug,
      updated_at: nowIso,
    },
    { onConflict: "id" },
  );

  await admin
    .from("atendimento_conversations")
    .update({
      offline_message_notification_sent: false,
      offline_message_notification_sent_at: null,
    })
    .eq("id", params.conversationId);
}

export async function removeAtendimentoPresenceSession(sessionId: string) {
  if (!String(sessionId ?? "").trim()) return;
  const admin = createSupabaseAdminClient();
  await admin.from("atendimento_presence_sessions").delete().eq("id", sessionId);
}

export async function getAtendimentoActivePresenceCount(conversationId: string) {
  const admin = createSupabaseAdminClient();
  const activeSinceIso = new Date(Date.now() - ATENDIMENTO_PRESENCE_SESSION_TTL_MS).toISOString();
  await admin
    .from("atendimento_presence_sessions")
    .delete()
    .eq("conversation_id", conversationId)
    .lt("updated_at", activeSinceIso);
  const { count } = await admin
    .from("atendimento_presence_sessions")
    .select("id", { count: "exact", head: true })
    .eq("conversation_id", conversationId)
    .gte("updated_at", activeSinceIso);
  return Number(count ?? 0);
}

export async function getAuthenticatedAtendimentoConversationAccess(publicSlug: string) {
  const auth = await requireAuthenticatedAtendimentoParticipant();
  if (!auth.ok || !auth.user?.id) {
    return { ok: false as const, status: 401, error: "Sessão expirada. Faça login novamente." };
  }

  const admin = createSupabaseAdminClient();
  const { data: conversation } = await admin
    .from("atendimento_conversations")
    .select("id, lead_id, public_slug, bot_enabled")
    .eq("public_slug", publicSlug)
    .maybeSingle();

  if (!conversation?.id) {
    return { ok: false as const, status: 404, error: "Conversa não encontrada." };
  }

  const { data: lead } = await admin
    .from("atendimento_leads")
    .select("*")
    .eq("id", String(conversation.lead_id))
    .maybeSingle();

  if (!lead?.id) {
    return { ok: false as const, status: 404, error: "lead_not_found" };
  }

  if (String((lead as any).auth_user_id ?? "") !== auth.user.id) {
    return { ok: false as const, status: 403, error: "Você não tem permissão para acessar essa conversa." };
  }

  return { ok: true as const, auth, admin, conversation, lead };
}

export async function getAtendimentoConversationAccessForAttendant(conversationId: string) {
  const auth = await requireAtendimentoUser();
  if (!auth.ok || !auth.user?.email) {
    return { ok: false as const, status: 403, error: "Acesso negado. Faça login novamente." };
  }

  const admin = createSupabaseAdminClient();
  const { data: conversation } = await admin
    .from("atendimento_conversations")
    .select("id, lead_id, public_slug, offline_message_notification_sent, offline_message_notification_sent_at")
    .eq("id", conversationId)
    .maybeSingle();

  if (!conversation?.id) {
    return { ok: false as const, status: 404, error: "Conversa não encontrada." };
  }

  return { ok: true as const, auth, admin, conversation };
}

export async function getAtendimentoLeadFiles(leadId: string) {
  const admin = createSupabaseAdminClient();
  const { data: conversation } = await admin
    .from("atendimento_conversations")
    .select("id")
    .eq("lead_id", leadId)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();

  if (!conversation?.id) {
    return [];
  }

  const { data: files } = await admin
    .from("atendimento_messages")
    .select("id, conversation_id, sender_role, content_text, media_type, media_url, mime_type, file_name, file_size_bytes, created_at")
    .eq("conversation_id", String(conversation.id))
    .not("media_url", "is", null)
    .order("created_at", { ascending: false });

  return (files ?? []).map((file) => ({
    ...(file as any),
    lead_id: leadId,
  }));
}

async function ensureAtendimentoFilesBucket() {
  const admin = createSupabaseAdminClient();
  const { data: buckets, error: bucketsError } = await admin.storage.listBuckets();
  if (!bucketsError && buckets?.some((bucket) => String(bucket.name ?? bucket.id ?? "") === ATENDIMENTO_FILES_BUCKET)) {
    return;
  }

  const { error: createError } = await admin.storage.createBucket(ATENDIMENTO_FILES_BUCKET, {
    public: true,
    fileSizeLimit: 262144000,
    allowedMimeTypes: [...ATENDIMENTO_ALLOWED_UPLOAD_MIME_TYPES],
  });

  if (createError) {
    const message = String(createError.message ?? "").toLowerCase();
    if (!message.includes("already exists") && !message.includes("duplicate")) {
      throw createError;
    }
  }
}

export async function uploadAtendimentoFileToStorage(params: {
  conversationId: string;
  senderRole: "lead" | "attendant";
  file: File;
}) {
  const mimeType = String(params.file.type ?? "").trim().toLowerCase();
  const mediaType = getAtendimentoMediaTypeFromMimeType(mimeType);
  if (!mediaType) {
    throw new Error("Tipo de arquivo não permitido.");
  }

  const admin = createSupabaseAdminClient();
  await ensureAtendimentoFilesBucket();
  const storagePath = buildAtendimentoStoragePath({
    conversationId: params.conversationId,
    senderRole: params.senderRole,
    originalFileName: params.file.name,
  });
  const arrayBuffer = await params.file.arrayBuffer();
  let { error } = await admin.storage.from(ATENDIMENTO_FILES_BUCKET).upload(storagePath, arrayBuffer, {
    contentType: mimeType,
    upsert: false,
  });

  if (error && String(error.message ?? "").toLowerCase().includes("bucket not found")) {
    await ensureAtendimentoFilesBucket();
    const retry = await admin.storage.from(ATENDIMENTO_FILES_BUCKET).upload(storagePath, arrayBuffer, {
      contentType: mimeType,
      upsert: false,
    });
    error = retry.error;
  }

  if (error) {
    const msg = String(error.message ?? "").trim();
    if (msg.toLowerCase().includes("file too large") || msg.toLowerCase().includes("exceeds")) {
      throw new Error("Arquivo muito grande. Tamanho máximo permitido: 5 MB.");
    }
    throw new Error(msg || "Não foi possível salvar o arquivo. Tente novamente.");
  }

  const { data } = admin.storage.from(ATENDIMENTO_FILES_BUCKET).getPublicUrl(storagePath);

  return {
    media_url: String(data.publicUrl ?? "").trim(),
    media_type: mediaType,
    mime_type: mimeType || null,
    file_name: String(params.file.name ?? "").trim() || null,
    file_size_bytes: Number(params.file.size ?? 0) || 0,
    storage_path: storagePath,
  };
}

export async function findLeadByPhone(params: { phone: string; userId?: string | null }) {
  const admin = createSupabaseAdminClient();
  const normalizedSearch = normalizePhoneDigitsOnly(params.phone);
  if (!normalizedSearch) return null;

  function phoneCandidates(base: string): string[] {
    const out = new Set<string>();
    out.add(base);
    if (base.startsWith("55") && base.length >= 12) {
      out.add(base.slice(2));
    } else if (base.length >= 10 && !base.startsWith("55")) {
      out.add(`55${base}`);
    }
    if (base.length === 10 && !base.startsWith("55")) {
      const ddd = base.slice(0, 2);
      const rest = base.slice(2);
      out.add(`${ddd}9${rest}`);
      out.add(`55${ddd}9${rest}`);
    } else if (base.length === 11 && !base.startsWith("55") && base[2] === "9") {
      const ddd = base.slice(0, 2);
      const rest = base.slice(3);
      out.add(`${ddd}${rest}`);
      out.add(`55${ddd}${rest}`);
    } else if (base.length === 13 && base.startsWith("55") && base[4] === "9") {
      const ddd = base.slice(2, 4);
      const rest = base.slice(5);
      out.add(`55${ddd}${rest}`);
      out.add(`${ddd}${rest}`);
    } else if (base.length === 12 && base.startsWith("55")) {
      const ddd = base.slice(2, 4);
      const rest = base.slice(4);
      out.add(`55${ddd}9${rest}`);
      out.add(`${ddd}9${rest}`);
    }
    return Array.from(out);
  }

  const candidates = phoneCandidates(normalizedSearch);

  let byDirect: any = null;
  try {
    const selStar = await admin
      .from("atendimento_leads")
      .select("*")
      .in("phone", candidates)
      .order("created_at", { ascending: false })
      .limit(10)
      .maybeSingle();
    if (!selStar.error && selStar.data && (selStar.data as any).id) {
      byDirect = selStar.data as any;
    }
  } catch {}
  if (!byDirect) {
    try {
      const selMin = await admin
        .from("atendimento_leads")
        .select("id, phone, full_name, funnel_stage, status, recurring_registration_step, recurring_registration_password, signup_password_raw_temp, recurring_class_weekday, recurring_class_weekday_label, recurring_class_professor_time, recurring_class_lead_time, recurring_class_professor_name, recurring_class_professor_phone, recurring_class_professor_timezone, recurring_class_lead_timezone, plan_name, plan_monthly_value, payment_status, payment_confirmed_at, contract_pdf_url, contract_signed_at, contract_status, enrollment_number, state, city, country, timezone, cpf, legal_responsible_name, legal_responsible_cpf, student_email, email")
        .in("phone", candidates)
        .order("created_at", { ascending: false })
        .limit(10)
        .maybeSingle();
      if (!selMin.error && selMin.data && (selMin.data as any).id) {
        byDirect = selMin.data as any;
      }
    } catch {}
  }

  if (byDirect && byDirect.id) {
    return byDirect as any;
  }

  const { data: byAll } = await admin
    .from("atendimento_leads")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(300);

  const rowsAll = (byAll ?? []) as any[];
  if (!rowsAll?.length) {
    try {
      const selMinAll = await admin
        .from("atendimento_leads")
        .select("id, phone, full_name, funnel_stage, status, recurring_registration_step, recurring_registration_password, signup_password_raw_temp, recurring_class_weekday, recurring_class_weekday_label, recurring_class_professor_time, recurring_class_lead_time, recurring_class_professor_name, recurring_class_professor_phone, recurring_class_professor_timezone, recurring_class_lead_timezone, plan_name, plan_monthly_value, payment_status, payment_confirmed_at, contract_pdf_url, contract_signed_at, contract_status, enrollment_number, state, city, country, timezone, cpf, legal_responsible_name, legal_responsible_cpf, student_email, email")
        .order("created_at", { ascending: false })
        .limit(300);
      if (selMinAll && !selMinAll.error && Array.isArray(selMinAll.data)) {
        rowsAll.push(...(selMinAll.data as any[]));
      }
    } catch {}
  }
  for (const row of rowsAll) {
    const storedNorm = normalizePhoneDigitsOnly(row?.phone);
    if (!storedNorm) continue;
    const rowCandidates = phoneCandidates(storedNorm);
    if (rowCandidates.includes(normalizedSearch)) {
      return row as any;
    }
    for (const cand of candidates) {
      if (rowCandidates.includes(cand)) {
        return row as any;
      }
    }
  }

  const { data: byAssigned } = await admin
    .from("atendimento_leads")
    .select("*")
    .eq("assigned_user_email", ATENDIMENTO_EMAIL)
    .order("created_at", { ascending: false })
    .limit(300);

  const rows = (byAssigned ?? []) as any[];
  for (const row of rows) {
    if (phoneMatches(row?.phone, normalizedSearch)) {
      return row as any;
    }
  }

  return null;
}

export async function findLeadConversationByChannel(params: {
  leadId: string;
  channel: string;
}) {
  const admin = createSupabaseAdminClient();
  const { data } = await admin
    .from("atendimento_conversations")
    .select("*")
    .eq("lead_id", String(params.leadId))
    .eq("channel", String(params.channel))
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  return (data as any) ?? null;
}

export async function ensureWhatsAppLeadAndConversation(params: {
  phone: string;
  userId: string;
  creationOrigin: "zapi_from_header" | "trusted_explicit_call";
  firstNameFromMessage?: string | null;
  initialState?: string | null;
  initialStateNormalized?: string | null;
  initialTimezone?: string | null;
  initialCountry?: string | null;
}) {
  const admin = createSupabaseAdminClient();

  const allowedOrigins = new Set<unknown>(["zapi_from_header", "trusted_explicit_call"]);
  if (!allowedOrigins.has(params.creationOrigin)) {
    return null;
  }

  const normalizedPhone = normalizePhoneDigitsOnly(params.phone);
  if (!normalizedPhone || !isValidWhatsAppUserPhone(normalizedPhone)) {
    throw new Error(
      `Telefone informado nao corresponde a um usuario WhatsApp valido: ${normalizedPhone ? "len=" + normalizedPhone.length : "empty"}`,
    );
  }

  {
    const { data: instRow } = await admin
      .from("whatsapp_instances")
      .select("phone, instance_id")
      .eq("user_id", String(params.userId ?? ""))
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    const { data: instRowGlobal } = await admin
      .from("whatsapp_instances")
      .select("phone, instance_id")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    let allInstancePhones: string[] = [];
    try {
      const { data: allInstRows } = await admin
        .from("whatsapp_instances")
        .select("phone")
        .not("phone", "is", null);
      allInstancePhones = (allInstRows ?? [])
        .map((r: any) => String(r?.phone ?? "").replace(/\D/g, ""))
        .filter((d: string) => d.length >= 10);
    } catch (_e) {}
    const candidateOurPhones: string[] = [];
    const p1 = String((instRow as any)?.phone ?? "").replace(/\D/g, "");
    if (p1.length >= 10) candidateOurPhones.push(p1);
    const p2 = String((instRowGlobal as any)?.phone ?? "").replace(/\D/g, "");
    if (p2.length >= 10) candidateOurPhones.push(p2);
    for (const extra of allInstancePhones) {
      if (!candidateOurPhones.includes(extra)) candidateOurPhones.push(extra);
    }
    for (const ourPhoneDigits of candidateOurPhones) {
      if (ourPhoneDigits.length >= 10 && normalizedPhone.length >= 10) {
        const ourKey = ourPhoneDigits.slice(-10);
        const rowKey = normalizedPhone.slice(-10);
        if (ourKey === rowKey || normalizedPhone.endsWith(ourKey) || ourPhoneDigits.endsWith(rowKey)) {
          return null;
        }
      }
    }
  }

  const hiddenBlocklist = await (async () => {
    try {
      const { loadHiddenWhatsAppPhoneBlocklist } = await import("@/lib/painelHiddenPhones");
      return (await loadHiddenWhatsAppPhoneBlocklist({ supabaseAdmin: admin })) ?? new Set<string>();
    } catch (_e) {
      return new Set<string>();
    }
  })();
  if (hiddenBlocklist.size > 0) {
    const { areBrazilianPhonesEquivalent } = await import("@/lib/painelHiddenPhones");
    let isBlocked = false;
    for (const blocked of hiddenBlocklist) {
      if (areBrazilianPhonesEquivalent(normalizedPhone, blocked)) {
        isBlocked = true;
        break;
      }
    }
    if (isBlocked) {
      return null;
    }
  }

  const publicLink = await ensureAtendimentoPublicLink();

  let lead = await findLeadByPhone({ phone: normalizedPhone, userId: params.userId });

  if (!lead?.id) {
    let anyEquivalentPhoneHasCancelledBooking = false;
    try {
      const norm10 = normalizedPhone.slice(-10);
      const { data: widePhoneRows } = await admin
        .from("atendimento_leads")
        .select("id, phone, latest_experimental_class_cancelled_at")
        .order("created_at", { ascending: false })
        .limit(800);
      const wideRows = (widePhoneRows ?? []) as any[];
      for (const wrow of wideRows) {
        if (!wrow?.phone) continue;
        if (!phoneMatches(String(wrow.phone), normalizedPhone)) continue;
        const cancelledAtRaw = String(wrow?.latest_experimental_class_cancelled_at ?? "").trim();
        if (cancelledAtRaw && cancelledAtRaw !== "null") {
          anyEquivalentPhoneHasCancelledBooking = true;
          break;
        }
        try {
          const { data: bookingMaybe } = await admin
            .from("atendimento_experimental_class_bookings")
            .select("id")
            .eq("lead_id", String(wrow.id))
            .eq("status", "cancelled")
            .limit(1)
            .maybeSingle();
          if ((bookingMaybe as any)?.id) {
            anyEquivalentPhoneHasCancelledBooking = true;
            break;
          }
        } catch (_eIn) {}
      }
    } catch (_e) {}
    if (anyEquivalentPhoneHasCancelledBooking) {
      return null;
    }

    const nameRaw = String(params.firstNameFromMessage ?? "").trim() || null;
    const initialState = params.initialState ? String(params.initialState).trim() : null;
    const initialCountry = params.initialCountry ? String(params.initialCountry).trim() : null;
    const initialTimezone = params.initialTimezone ? String(params.initialTimezone).trim() : null;

    const leadPatch: Record<string, unknown> = {
      phone: normalizedPhone,
      origin: "whatsapp_trafego_pago",
      status: "novo_lead",
      funnel_stage: "novo_lead",
      assigned_user_email: ATENDIMENTO_EMAIL,
      unread_count: 0,
      is_new_for_attendant: true,
      ...(nameRaw ? { full_name: nameRaw } : {}),
      ...(initialState ? { state: initialState } : {}),
      ...(initialCountry ? { country: initialCountry } : {}),
      ...(initialTimezone ? { timezone: initialTimezone } : {}),
    };

    const { data: createdLead } = await admin
      .from("atendimento_leads")
      .insert(leadPatch as any)
      .select("*")
      .maybeSingle();

    lead = createdLead;
  } else {
    const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (!String((lead as any)?.phone ?? "").trim()) {
      updates.phone = normalizedPhone;
    }
    if (params.initialState && !String((lead as any)?.state ?? "").trim()) {
      updates.state = String(params.initialState).trim();
    }
    if (params.initialTimezone && !String((lead as any)?.timezone ?? "").trim()) {
      updates.timezone = String(params.initialTimezone).trim();
    }
    if (params.initialCountry && !String((lead as any)?.country ?? "").trim()) {
      updates.country = String(params.initialCountry).trim();
    }
    if (Object.keys(updates).length > 1) {
      const { data: refreshed } = await admin
        .from("atendimento_leads")
        .update(updates as any)
        .eq("id", String((lead as any).id))
        .select("*")
        .maybeSingle();
      if (refreshed) lead = refreshed;
    }
  }

  if (!(lead as any)?.id) {
    throw new Error("Não foi possível preparar o lead para atendimento via WhatsApp.");
  }

  let conversation = await findLeadConversationByChannel({
    leadId: String((lead as any).id),
    channel: "whatsapp",
  });

  if (!conversation?.id) {
    const { data: createdConversation } = await admin
      .from("atendimento_conversations")
      .insert({
        lead_id: String((lead as any).id),
        public_link_id: String(publicLink.id ?? ""),
        channel: "whatsapp",
        public_slug: makeConversationSessionSlug(),
        bot_enabled: true,
      })
      .select("*")
      .maybeSingle();
    conversation = createdConversation;
  }

  if (!conversation?.id) {
    throw new Error("Não foi possível preparar a conversa para atendimento via WhatsApp.");
  }

  return {
    lead: lead as any,
    conversation: conversation as any,
    publicLink: {
      slug: String(publicLink.slug ?? ATENDIMENTO_PUBLIC_LINK_SLUG),
      public_url: publicLink.public_url,
    },
  };
}

export async function hasAnyBotMessage(params: { conversationId: string }) {
  const admin = createSupabaseAdminClient();
  const { count, error } = await admin
    .from("atendimento_messages")
    .select("id", { count: "exact", head: true })
    .eq("conversation_id", String(params.conversationId))
    .eq("sender_role", "bot");

  if (error) {
    throw new Error(error.message || "Falha ao verificar mensagens do bot.");
  }
  return Number(count ?? 0) > 0;
}

export async function formalizeAndPersistContract(params: {
  admin?: ReturnType<typeof createSupabaseAdminClient>;
  leadId: string;
  conversationId?: string | null;
  enrollmentNumber?: string | null;
}) {
  const admin = params.admin ?? createSupabaseAdminClient();
  const leadId = String(params.leadId ?? "").trim();
  const conversationId = params.conversationId
    ? String(params.conversationId).trim() || null
    : null;
  const preferredEnrollmentNumber = String(params.enrollmentNumber ?? "").trim() || null;

  const { data: lead, error: leadErr } = await admin
    .from("atendimento_leads")
    .select("*")
    .eq("id", leadId)
    .limit(1)
    .maybeSingle();
  if (leadErr) return { ok: false, error: leadErr.message };
  if (!lead) return { ok: false, error: "Lead não encontrado." };

  let historyByField: Record<string, string> = {};
  try {
    const { data: hData } = await admin
      .from("atendimento_history_events")
      .select("event_type, details, created_at")
      .eq("lead_id", leadId)
      .eq("event_type", "contract_field_updated")
      .order("created_at", { ascending: false })
      .limit(50);
    const seen = new Set<string>();
    for (const ev of (hData ?? []) as any[]) {
      const details = (ev?.details ?? {}) as Record<string, unknown>;
      const field = String(details?.field ?? "").trim();
      if (!field || seen.has(field)) continue;
      const value = details?.value;
      if (value === null || value === undefined) continue;
      const strVal = typeof value === "string" ? value : String(value ?? "");
      if (strVal) {
        historyByField[field] = strVal;
        seen.add(field);
      }
    }
  } catch {}

  const effectiveLead: any = { ...(lead ?? {}) };

  const contractFull = typeof effectiveLead.contract_full_name === "string" ? String(effectiveLead.contract_full_name).trim() : "";
  const historyFull = String(historyByField["full_name"] ?? "").trim();
  if (contractFull || historyFull) {
    effectiveLead.full_name = contractFull || historyFull;
  }

  const signedAt = new Date().toISOString();
  const contractData = buildContractData({
    lead: effectiveLead as any,
    overrideSignedAtIso: signedAt,
  });
  const htmlSnapshot = buildContractHtml(contractData);
  const pdfBytes = await buildContractPdfBytes(contractData);
  const fileName = buildContractFileName(effectiveLead as any);
  const storagePath = `atendimento/contratos/${String((lead as any).id ?? leadId).slice(0, 12)}_${fileName}`;

  const { data: uploadData, error: uploadErr } = await admin.storage
    .from(ATENDIMENTO_FILES_BUCKET)
    .upload(storagePath, Buffer.from(pdfBytes), {
      contentType: "application/pdf",
      upsert: true,
    });
  if (uploadErr) return { ok: false, error: uploadErr.message };

  const { data: publicUrlData } = admin.storage
    .from(ATENDIMENTO_FILES_BUCKET)
    .getPublicUrl(String(uploadData?.path ?? storagePath));
  const publicUrl = String(publicUrlData?.publicUrl ?? "").trim() || null;

  const funnel = String((lead as any).funnel_stage ?? "").trim();
  const status = String((lead as any).status ?? "").trim();
  const existingEnrollment =
    typeof (lead as any).enrollment_number === "string" &&
    String((lead as any).enrollment_number).trim().length > 0;
  const contractDataAny = contractData as any;
  const currentPaymentStatus = String((lead as any)?.payment_status ?? "").trim().toLowerCase();
  const paymentExplicitlyConfirmed =
    currentPaymentStatus === "confirmado" ||
    Boolean(contractDataAny?.paymentStatus === "confirmado") ||
    Boolean(contractDataAny?.paymentConfirmed === true);
  const advanceToPaymentPendingConfirmation =
    !paymentExplicitlyConfirmed &&
    (Boolean(
      (lead as any)?.recurring_registration_step &&
        Number((lead as any).recurring_registration_step) >= 10,
    ) ||
      Boolean(contractDataAny?.origin === "contract_finalize_payment"));

  const leadPatch: Record<string, unknown> = {
    contract_status: "assinado",
    contract_signed_at: signedAt,
    contract_pdf_url: publicUrl,
    contract_html_snapshot: htmlSnapshot,
    updated_at: signedAt,
    payment_status:
      currentPaymentStatus === "confirmado" ||
      currentPaymentStatus === "nao_realizado"
        ? (lead as any).payment_status
        : "pendente_confirmacao",
    payment_confirmed_at:
      currentPaymentStatus === "confirmado"
        ? ((lead as any).payment_confirmed_at ?? signedAt)
        : currentPaymentStatus === "nao_realizado"
          ? null
          : null,
    payment_rejected_at:
      currentPaymentStatus === "nao_realizado"
        ? ((lead as any).payment_rejected_at ?? signedAt)
        : null,
  };

  if (paymentExplicitlyConfirmed || existingEnrollment) {
    if (funnel !== "matriculado" && funnel !== "encerrado") {
      leadPatch.funnel_stage = "matriculado";
    }
    if (status !== "matriculado" && status !== "encerrado" && status !== "aluno") {
      leadPatch.status = "matriculado";
    }
  } else if (advanceToPaymentPendingConfirmation) {
    const currentStageIdx = ATENDIMENTO_STAGE_ORDER.indexOf(
      (funnel as (typeof ATENDIMENTO_STAGE_ORDER)[number]) ??
        ("" as (typeof ATENDIMENTO_STAGE_ORDER)[number]),
    );
    const currentStatusIdx = ATENDIMENTO_STATUS_ORDER.indexOf(
      (status as (typeof ATENDIMENTO_STATUS_ORDER)[number]) ??
        ("" as (typeof ATENDIMENTO_STATUS_ORDER)[number]),
    );
    const targetStageIdx = ATENDIMENTO_STAGE_ORDER.indexOf("pagamento_pendente_confirmacao");
    const targetStatusIdx = ATENDIMENTO_STATUS_ORDER.indexOf("pagamento_pendente_confirmacao");
    if (targetStageIdx >= 0 && (currentStageIdx < 0 || currentStageIdx < targetStageIdx)) {
      leadPatch.funnel_stage = "pagamento_pendente_confirmacao";
    }
    if (targetStatusIdx >= 0 && (currentStatusIdx < 0 || currentStatusIdx < targetStatusIdx)) {
      leadPatch.status = "pagamento_pendente_confirmacao";
    }
  } else {
    if (funnel !== "contrato_assinado" && funnel !== "matriculado" && funnel !== "encerrado"
        && funnel !== "pagamento_pendente_confirmacao" && funnel !== "pagamento_nao_realizado"
        && funnel !== "matricula_confirmada") {
      leadPatch.funnel_stage = "contrato_assinado";
    }
    if (
      status !== "contrato_assinado" &&
      status !== "matriculado" &&
      status !== "encerrado" &&
      status !== "aluno" &&
      status !== "pagamento_pendente_confirmacao" &&
      status !== "pagamento_nao_realizado" &&
      status !== "matricula_confirmada"
    ) {
      leadPatch.status = "contrato_assinado";
    }
  }

  let enrollmentNumber =
    preferredEnrollmentNumber ??
    (typeof (lead as any).enrollment_number === "string"
      ? String((lead as any).enrollment_number).trim()
      : "");
  if (!enrollmentNumber) {
    try {
      const { data: histRow } = await admin
        .from("atendimento_history_events")
        .select("id, event_type, details, created_at")
        .eq("lead_id", leadId)
        .eq("event_type", "enrollment_number_generated")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle() as any;
      if (histRow && typeof (histRow as any)?.details === "object" && (histRow as any).details != null) {
        const maybe = String(((histRow as any).details as any)?.enrollment_number ?? "").trim();
        if (maybe) enrollmentNumber = maybe;
      }
    } catch {}
  }
  if (!enrollmentNumber) {
    enrollmentNumber = (() => {
      const year = String(new Date().getUTCFullYear());
      const tail = Math.random().toString(36).replace(/[^a-z0-9]/g, "").slice(0, 3).toUpperCase().padEnd(3, "X");
      const ts = String(Date.now()).slice(-6);
      return `LB${year}${ts}0${tail}`;
    })();
  }
  if (enrollmentNumber) {
    leadPatch.enrollment_number = enrollmentNumber;
  }

  if (enrollmentNumber && !preferredEnrollmentNumber && !(typeof (lead as any).enrollment_number === "string" && String((lead as any).enrollment_number).trim().length > 0)) {
    try {
      await appendHistoryEvent({
        leadId,
        conversationId,
        eventType: "enrollment_number_generated",
        title: "Número de matrícula gerado",
        details: {
          enrollment_number: enrollmentNumber,
          gerado_em: signedAt,
        },
        actorType: "system",
      });
    } catch (_e) {}
  }

  try {
    await appendHistoryEvent({
      leadId,
      conversationId,
      eventType: "contrato_assinado",
      title: "Matrícula confirmada e PDF gerado",
      details: {
        contract_pdf_url: publicUrl,
        contract_signed_at: signedAt,
        local_assinatura: formatLocalizedDateSigned(signedAt),
        aluno: contractData.studentFullName,
        dia_aula: contractData.classWeekdayLabel,
        horario_aula: contractData.classTimeLabel,
        storage_path: storagePath,
        enrollment_number: enrollmentNumber || null,
      },
      actorType: "system",
    });
  } catch (_e) {}

  const runPatchFormalize = async (p: Record<string, unknown>): Promise<{ ok: boolean; error?: any }> => {
    const { error } = await admin
      .from("atendimento_leads")
      .update(p)
      .eq("id", leadId);
    if (!error) return { ok: true };
    const code = String((error as any)?.code ?? "").trim();
    if (code === "42703" || extractUndefinedColumnName((error as any)?.message) !== null) {
      const stripped = stripUndefinedColumnFromPatch(p, error);
      if (stripped.next) {
        if (Object.keys(stripped.next).length === 0) return { ok: true };
        return runPatchFormalize(stripped.next);
      }
    }
    return { ok: false, error };
  };
  const patchFormalize = await runPatchFormalize(leadPatch);
  if (!patchFormalize.ok) {
    return { ok: false, error: (patchFormalize as any).error?.message ?? "Falha ao formalizar contrato." };
  }

  try {
    await admin
      .from("atendimento_files")
      .insert({
        lead_id: leadId,
        conversation_id: conversationId,
        sender_role: "system",
        content_text:
          "Confirmação de matrícula – PDF gerado após formalização.",
        media_type: "document",
        media_url: publicUrl,
        mime_type: "application/pdf",
        file_name: fileName,
        file_size_bytes: Number(pdfBytes?.byteLength ?? 0) || null,
      });
  } catch (_e) {}

  return {
    ok: true,
    signed: true,
    contract_signed_at: signedAt,
    contract_pdf_url: publicUrl,
    contract_html_snapshot: htmlSnapshot,
    enrollment_number: enrollmentNumber || null,
  };
}

function buildSyntheticStudentEmail(phoneDigits: string) {
  const clean = String(phoneDigits ?? "").replace(/\D/g, "").trim();
  const tail = clean.slice(-10) || clean;
  if (!tail) return null;
  return `tel.${tail}@aluno.autobot.business`;
}

function extractStudentPasswordFromLead(lead: any) {
  const candidates = [
    (lead as any)?.recurring_registration_password,
    (lead as any)?.signup_password_raw_temp,
    (lead as any)?.password,
  ];
  for (const c of candidates) {
    if (typeof c === "string" && c.trim().length >= 4) return c.trim();
  }
  return null;
}

async function isStudentLoginPhoneMatch(admin: ReturnType<typeof createSupabaseAdminClient>, phone: string, studentPhone?: string | null) {
  const dig = (s: unknown) => String(s ?? "").replace(/\D/g, "");
  const refDig = dig(studentPhone ?? "");
  if (!refDig) return false;
  const cmp = dig(phone);
  if (!cmp) return false;
  return cmp.includes(refDig) || refDig.includes(cmp);
}

export function isLeadRecurringRegistrationConcluded(lead: unknown): boolean {
  const obj = (lead ?? {}) as Record<string, unknown>;
  const payStatusRaw = String(obj?.payment_status ?? "").trim().toLowerCase();
  const payConfirmedAtRaw = String(obj?.payment_confirmed_at ?? "").trim();
  const leadStatusRaw = String(obj?.status ?? "").trim().toLowerCase();
  const funnelRaw = String(obj?.funnel_stage ?? "").trim().toLowerCase();
  const recurringGroupPairId = String(obj?.recurring_class_group_pair_id ?? "").trim();
  const recurringGroupStatus = String(obj?.recurring_class_group_status ?? "")
    .trim()
    .toLowerCase();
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

export function hasLeadConfirmedPaymentForRecurringNotifications(lead: unknown): boolean {
  const obj = (lead ?? {}) as Record<string, unknown>;
  const recurringGroupPairId = String(obj?.recurring_class_group_pair_id ?? "").trim();
  const recurringGroupStatus = String(obj?.recurring_class_group_status ?? "")
    .trim()
    .toLowerCase();
  if (recurringGroupPairId && recurringGroupStatus !== "removed") {
    return true;
  }
  const payStatusRaw = String(
    obj?.recurring_payment_status ?? obj?.payment_status ?? "",
  ).trim().toLowerCase();
  const payConfirmedAtRaw = String(
    obj?.recurring_payment_confirmed_at ?? obj?.payment_confirmed_at ?? "",
  ).trim();
  return payStatusRaw === "confirmado" || Boolean(payConfirmedAtRaw && payConfirmedAtRaw !== "null");
}

export type RecurringCalendarOccupiedInterval = {
  start_at: string;
  end_at: string;
  lead_id: string | null;
  lead_phone_digits: string | null;
  professor_phone_digits: string | null;
  source: "experimental_booking" | "recurring_schedule";
};

export function normalizeRecurringSchedulePhoneDigits(value: unknown): string {
  return String(value ?? "").replace(/\D/g, "").trim();
}

function buildRecurringOccupiedInterval(startAt: string, meta: {
  leadId?: string | null;
  leadPhoneDigits?: string | null;
  professorPhoneDigits?: string | null;
  source: "experimental_booking" | "recurring_schedule";
}): RecurringCalendarOccupiedInterval | null {
  const startRaw = String(startAt ?? "").trim();
  if (!startRaw) return null;
  const startMs = new Date(startRaw).getTime();
  if (!Number.isFinite(startMs)) return null;
  const endAt = new Date(startMs + EXPERIMENTAL_CLASS_DURATION_MINUTES * 60 * 1000).toISOString();
  return {
    start_at: startRaw,
    end_at: endAt,
    lead_id: String(meta.leadId ?? "").trim() || null,
    lead_phone_digits: normalizeRecurringSchedulePhoneDigits(meta.leadPhoneDigits),
    professor_phone_digits: normalizeRecurringSchedulePhoneDigits(meta.professorPhoneDigits),
    source: meta.source,
  };
}

export async function loadRecurringCalendarOccupiedIntervals(params: {
  admin: ReturnType<typeof createSupabaseAdminClient>;
  now?: Date;
  lookAheadWeeks?: number;
}): Promise<RecurringCalendarOccupiedInterval[]> {
  const admin = params.admin;
  const now = params.now ?? new Date();
  const lookAheadWeeks = Number.isFinite(Number(params.lookAheadWeeks))
    ? Math.max(6, Number(params.lookAheadWeeks))
    : 24;
  const endIso = new Date(now.getTime() + lookAheadWeeks * 7 * 24 * 60 * 60 * 1000).toISOString();
  const intervals: RecurringCalendarOccupiedInterval[] = [];

  try {
    const { data: bookedExperimental } = await admin
      .from("atendimento_experimental_class_bookings")
      .select("lead_id, professor_start_at, assigned_professor_phone, status")
      .in("status", ["scheduled", "confirmed", "in_progress"])
      .gte("professor_start_at", now.toISOString())
      .lt("professor_start_at", endIso);
    for (const row of Array.isArray(bookedExperimental) ? bookedExperimental : []) {
      const interval = buildRecurringOccupiedInterval(
        String((row as any)?.professor_start_at ?? "").trim(),
        {
          leadId: String((row as any)?.lead_id ?? "").trim() || null,
          professorPhoneDigits: String((row as any)?.assigned_professor_phone ?? "").trim() || null,
          source: "experimental_booking",
        },
      );
      if (interval) intervals.push(interval);
    }
  } catch (_error) {}

  try {
    const { data: recurringRows } = await admin
      .from("atendimento_leads")
      .select("*")
      .not("recurring_class_weekday", "is", null);
    for (const row of Array.isArray(recurringRows) ? recurringRows : []) {
      const weekdayRaw = String((row as any)?.recurring_class_weekday ?? "").trim().toLowerCase();
      if (!["mon", "tue", "wed", "thu", "fri", "sat", "sun"].includes(weekdayRaw)) continue;

      const professorTimeHHMM = /^\d{2}:\d{2}$/.test(String((row as any)?.recurring_class_professor_time ?? ""))
        ? String((row as any)?.recurring_class_professor_time ?? "").trim()
        : /^\d{2}:\d{2}$/.test(String((row as any)?.recurring_class_lead_time ?? ""))
          ? String((row as any)?.recurring_class_lead_time ?? "").trim()
          : "";
      if (!professorTimeHHMM) continue;

      const professorResolved = resolveRecurringClassAssignedProfessorPhone({
        flatAssignedPhone: String((row as any)?.recurring_class_professor_phone ?? "").trim() || null,
        flatAssignedName: String((row as any)?.recurring_class_professor_name ?? "").trim() || null,
      });
      const professorPhoneDigits = normalizeRecurringSchedulePhoneDigits(
        professorResolved?.phone ??
          String((row as any)?.recurring_class_professor_phone ?? "").trim(),
      );
      const leadPhoneDigits = normalizeRecurringSchedulePhoneDigits((row as any)?.phone);
      const professorTimeZone =
        String((row as any)?.recurring_class_professor_timezone ?? "").trim() ||
        String(
          process.env.EXPERIMENTAL_CLASS_PROFESSOR_TIME_ZONE ||
            process.env.ATENDIMENTO_PROFESSOR_TIME_ZONE ||
            ATENDIMENTO_PROFESSOR_TIME_ZONE,
        ).trim();
      const leadTimeZone =
        resolveLeadTimeZoneFromRecord({
          lead: row as Record<string, unknown>,
          fallbackTimeZone:
            String((row as any)?.recurring_class_lead_timezone ?? (row as any)?.timezone ?? "").trim() ||
            professorTimeZone,
        });
      const leadTimeHHMM = /^\d{2}:\d{2}$/.test(String((row as any)?.recurring_class_lead_time ?? ""))
        ? String((row as any)?.recurring_class_lead_time ?? "").trim()
        : professorTimeHHMM;

      let occurrence = calculateNextRecurringOccurrence({
        weekday: weekdayRaw as RecurringWeekdayKey,
        professorTimeHHMM,
        professorTimeZone,
        leadTimeZone,
        leadTimeHHMM,
        fromDate: now,
        maxWeeksToScan: lookAheadWeeks,
      });

      for (let weekIndex = 0; weekIndex < lookAheadWeeks && occurrence; weekIndex++) {
        const startRaw = String(occurrence.professorStartAt ?? "").trim();
        const startMs = new Date(startRaw).getTime();
        if (!Number.isFinite(startMs) || startRaw >= endIso) break;

        const interval = buildRecurringOccupiedInterval(startRaw, {
          leadId: String((row as any)?.id ?? "").trim() || null,
          leadPhoneDigits,
          professorPhoneDigits,
          source: "recurring_schedule",
        });
        if (interval) intervals.push(interval);

        occurrence = calculateNextRecurringOccurrence({
          weekday: weekdayRaw as RecurringWeekdayKey,
          professorTimeHHMM,
          professorTimeZone,
          leadTimeZone,
          leadTimeHHMM,
          fromDate: new Date(startMs + 60_000),
          maxWeeksToScan: lookAheadWeeks,
        });
      }
    }
  } catch (_error) {}

  return intervals;
}

export async function resolveRecurringDisplayOccurrenceMap(params: {
  admin: ReturnType<typeof createSupabaseAdminClient>;
  leads: Array<Record<string, unknown>>;
  now?: Date;
  lookAheadWeeks?: number;
}): Promise<Map<string, ReturnType<typeof calculateDisplayRecurringOccurrence>>> {
  const now = params.now ?? new Date();
  const lookAheadWeeks = Number.isFinite(Number(params.lookAheadWeeks))
    ? Math.max(6, Number(params.lookAheadWeeks))
    : 24;
  const occupiedIntervals = await loadRecurringCalendarOccupiedIntervals({
    admin: params.admin,
    now,
    lookAheadWeeks,
  });
  const resolved = new Map<string, ReturnType<typeof calculateDisplayRecurringOccurrence>>();

  for (const lead of params.leads ?? []) {
    const leadId = String((lead as any)?.id ?? "").trim();
    if (!leadId) continue;

    const weekdayRaw = String((lead as any)?.recurring_class_weekday ?? "").trim().toLowerCase();
    if (!["mon", "tue", "wed", "thu", "fri", "sat", "sun"].includes(weekdayRaw)) continue;

    const professorTimeHHMM = /^\d{2}:\d{2}$/.test(String((lead as any)?.recurring_class_professor_time ?? ""))
      ? String((lead as any)?.recurring_class_professor_time ?? "").trim()
      : /^\d{2}:\d{2}$/.test(String((lead as any)?.recurring_class_lead_time ?? ""))
        ? String((lead as any)?.recurring_class_lead_time ?? "").trim()
        : "";
    if (!professorTimeHHMM) continue;

    const professorResolved = resolveRecurringClassAssignedProfessorPhone({
      flatAssignedPhone: String((lead as any)?.recurring_class_professor_phone ?? "").trim() || null,
      flatAssignedName: String((lead as any)?.recurring_class_professor_name ?? "").trim() || null,
    });
    const professorPhoneDigits = normalizeRecurringSchedulePhoneDigits(
      professorResolved?.phone ??
        String((lead as any)?.recurring_class_professor_phone ?? "").trim(),
    );
    const leadPhoneDigits = normalizeRecurringSchedulePhoneDigits((lead as any)?.phone);

    const relevantIntervals: RecurringOccupiedInterval[] = occupiedIntervals
      .filter((interval) => {
        if (interval.source === "recurring_schedule" && String(interval.lead_id ?? "").trim() === leadId) {
          return false;
        }

        const professorMatches =
          professorPhoneDigits &&
          interval.professor_phone_digits &&
          professorPhoneDigits === interval.professor_phone_digits;
        const leadMatches =
          (leadId && String(interval.lead_id ?? "").trim() === leadId) ||
          (leadPhoneDigits &&
            interval.lead_phone_digits &&
            leadPhoneDigits === interval.lead_phone_digits);

        return Boolean(professorMatches || leadMatches);
      })
      .map((interval) => ({
        startAt: interval.start_at,
        endAt: interval.end_at,
      }));

    const occurrenceSearchFromDate = resolveRecurringOccurrenceSearchFromDate({
      now,
      firstClassAt: resolveRecurringDisplayAnchorIso({ lead, now }),
    });
    const occurrence = calculateDisplayRecurringOccurrence({
      weekday: weekdayRaw as RecurringWeekdayKey,
      professorTimeHHMM,
      professorTimeZone:
        String((lead as any)?.recurring_class_professor_timezone ?? "").trim() || null,
      leadTimeZone:
        resolveLeadTimeZoneFromRecord({
          lead: lead as Record<string, unknown>,
          fallbackTimeZone:
            String((lead as any)?.recurring_class_lead_timezone ?? (lead as any)?.timezone ?? "").trim() ||
            null,
        }),
      leadTimeHHMM:
        String((lead as any)?.recurring_class_lead_time ?? (lead as any)?.recurring_class_professor_time ?? "").trim() ||
        null,
      fromDate: occurrenceSearchFromDate,
      lastNotifiedOccurrenceStartAt: String(
        (lead as any)?.recurring_class_last_notified_occurrence_start_at ?? "",
      ).trim(),
      studentNotificationSentAt: String(
        (lead as any)?.recurring_class_student_start_notification_sent_at ?? "",
      ).trim(),
      attendantNotificationSentAt: String(
        (lead as any)?.recurring_class_attendant_start_notification_sent_at ?? "",
      ).trim(),
      occupiedIntervals: relevantIntervals,
      maxWeeksToScan: lookAheadWeeks,
    });

    if (occurrence) {
      resolved.set(leadId, occurrence);
    }
  }

  return resolved;
}

type PaymentHistoryMetaForRecurring = {
  payment_status: "confirmado" | "nao_realizado" | "pendente_confirmacao" | null;
  payment_confirmed_at: string | null;
};

export async function loadPaymentHistoryMetaByLeadIds(
  admin: ReturnType<typeof createSupabaseAdminClient>,
  leadIds: string[],
): Promise<Map<string, PaymentHistoryMetaForRecurring>> {
  const ids = Array.from(
    new Set(
      leadIds
        .map((value) => String(value ?? "").trim())
        .filter(Boolean),
    ),
  );
  const metaByLeadId = new Map<string, PaymentHistoryMetaForRecurring>();
  if (ids.length === 0) return metaByLeadId;

  const { data: historyEvents, error } = await admin
    .from("atendimento_history_events")
    .select("lead_id, event_type, created_at, details")
    .in("lead_id", ids)
    .in("event_type", [
      "recurring_payment_confirmed",
      "recurring_payment_rejected",
      "recurring_payment_intent_registered",
      "attendant_clicked_payment_sim",
      "attendant_clicked_payment_nao",
    ])
    .order("created_at", { ascending: false });

  if (error || !Array.isArray(historyEvents)) return metaByLeadId;

  const PAYMENT_PRIORITY: Record<string, number> = {
    confirmado: 100,
    nao_realizado: 50,
    pendente_confirmacao: 10,
  };

  for (const event of historyEvents) {
    const leadId = String((event as any)?.lead_id ?? "").trim();
    if (!leadId) continue;
    const eventType = String((event as any)?.event_type ?? "").trim().toLowerCase();
    const createdAt = String((event as any)?.created_at ?? "").trim() || null;
    const details = ((event as any)?.details ?? {}) as Record<string, unknown>;
    const existing = metaByLeadId.get(leadId);
    const existingRank = existing?.payment_status
      ? PAYMENT_PRIORITY[existing.payment_status] ?? 0
      : 0;

    let candidateStatus: PaymentHistoryMetaForRecurring["payment_status"] = null;
    let candidateConfirmedAt: string | null = null;

    if (eventType === "recurring_payment_confirmed" || eventType === "attendant_clicked_payment_sim") {
      candidateStatus = "confirmado";
      candidateConfirmedAt =
        (typeof details?.confirmed_at === "string" ? String(details.confirmed_at).trim() : "") ||
        createdAt ||
        null;
    } else if (
      eventType === "recurring_payment_rejected" ||
      eventType === "attendant_clicked_payment_nao"
    ) {
      candidateStatus = "nao_realizado";
    } else if (eventType === "recurring_payment_intent_registered") {
      candidateStatus = "pendente_confirmacao";
    }

    if (!candidateStatus) continue;
    const candidateRank = PAYMENT_PRIORITY[candidateStatus] ?? 0;
    if (!existing || candidateRank > existingRank) {
      metaByLeadId.set(leadId, {
        payment_status: candidateStatus,
        payment_confirmed_at: candidateConfirmedAt,
      });
    }
  }

  return metaByLeadId;
}

export async function hasLeadConfirmedPaymentForRecurringNotificationsResolved(params: {
  admin: ReturnType<typeof createSupabaseAdminClient>;
  lead: unknown;
  leadId?: string | null;
}): Promise<boolean> {
  const { admin, lead, leadId } = params;
  if (hasLeadConfirmedPaymentForRecurringNotifications(lead)) return true;
  const resolvedLeadId =
    String(leadId ?? (lead as Record<string, unknown> | null | undefined)?.id ?? "").trim();
  if (!resolvedLeadId) return false;
  const paymentMeta = await loadPaymentHistoryMetaByLeadIds(admin, [resolvedLeadId]);
  const historyMeta = paymentMeta.get(resolvedLeadId);
  return (
    String(historyMeta?.payment_status ?? "").trim().toLowerCase() === "confirmado" ||
    Boolean(String(historyMeta?.payment_confirmed_at ?? "").trim())
  );
}

export async function ensureStudentAuthUserCreatedForLead(params: {
  admin: ReturnType<typeof createSupabaseAdminClient>;
  leadId: string;
  lead: any;
  dashboardLink?: string | null;
}) {
  const { admin, leadId, lead } = params;
  if (!lead?.id) return { ok: false, created: false, userId: null, email: null };
  const rawPhone = String(lead.phone ?? (lead as any)?.telefone ?? "").trim();
  const phoneDigits = rawPhone.replace(/\D/g, "");
  const studentEmailFromLead =
    typeof (lead as any)?.student_email === "string" &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String((lead as any).student_email).trim())
      ? String((lead as any).student_email).trim()
      : typeof (lead as any)?.email === "string" &&
          /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String((lead as any).email).trim())
        ? String((lead as any).email).trim()
        : null;
  const studentPassword = extractStudentPasswordFromLead(lead);
  if (!studentPassword) return { ok: false, created: false, userId: null, email: studentEmailFromLead };
  const authPassword = buildStudentAuthPassword(studentPassword);

  let email = studentEmailFromLead || buildSyntheticStudentEmail(phoneDigits);
  if (!email) return { ok: false, created: false, userId: null, email: null };
  const fullName =
    typeof lead.full_name === "string" && lead.full_name.trim()
      ? lead.full_name.trim()
      : "Aluno(a) Lucas Brum Online Music USA";

  let userId: string | null = null;
  let created = false;
  try {
    const { data: existing } = await admin.auth.admin.listUsers({
      perPage: 50,
    });
    let match: any = null;
    let mustDeleteBeforeRecreate = false;
    if (Array.isArray((existing as any)?.users)) {
      for (const u of (existing as any).users) {
        const uEmail = String(u.email ?? "").toLowerCase();
        const uPhone = String(u.phone ?? u.phone_number ?? "").trim();
        let isMatch = false;
        if (uEmail && uEmail === email.toLowerCase()) {
          isMatch = true;
        } else if (phoneDigits && (await isStudentLoginPhoneMatch(admin, uPhone, phoneDigits))) {
          isMatch = true;
        }
        if (!isMatch) continue;
        const leadIdFromMeta =
          typeof u === "object" &&
          u !== null &&
          typeof (u as any).user_metadata === "object" &&
          (u as any).user_metadata !== null &&
          typeof (u as any).user_metadata.lead_id === "string"
            ? String((u as any).user_metadata.lead_id).trim()
            : "";
        let boundLeadExists = false;
        if (leadIdFromMeta) {
          try {
            const { data, error } = await admin
              .from("atendimento_leads")
              .select("id, auth_user_id")
              .eq("id", leadIdFromMeta)
              .maybeSingle();
            if (!error && data && (data as any).id) {
              const boundAuthUserId = String((data as any).auth_user_id ?? "").trim();
              if (boundAuthUserId === String(u.id ?? "").trim()) {
                boundLeadExists = true;
              }
            }
          } catch {}
        }
        if (!boundLeadExists && leadIdFromMeta) {
          try {
            const { data, error } = await admin
              .from("atendimento_leads")
              .select("id")
              .eq("auth_user_id", String(u.id ?? "").trim())
              .maybeSingle();
            if (!error && data && (data as any).id) boundLeadExists = true;
          } catch {}
        }
        if (!boundLeadExists) {
          try {
            const { data, error } = await admin
              .from("atendimento_leads")
              .select("id")
              .eq("auth_user_id", String(u.id ?? "").trim())
              .maybeSingle();
            if (!error && data && (data as any).id) boundLeadExists = true;
          } catch {}
        }
        if (!boundLeadExists) {
          try {
            await admin.from("profiles").delete().eq("user_id", String(u.id ?? "").trim());
          } catch {}
          try {
            await admin.auth.admin.deleteUser(String(u.id ?? "").trim());
          } catch {}
          continue;
        }
        if (leadIdFromMeta === leadId || !leadIdFromMeta) {
          match = u;
          break;
        } else {
          mustDeleteBeforeRecreate = true;
          try {
            await admin.from("profiles").delete().eq("user_id", String(u.id ?? "").trim());
          } catch {}
          try {
            await admin.auth.admin.deleteUser(String(u.id ?? "").trim());
          } catch {}
        }
      }
    }
    if (mustDeleteBeforeRecreate) {
      match = null;
    }
    if (match && typeof match === "object" && "id" in match) {
      userId = String((match as any).id);
      try {
        await admin.auth.admin.updateUserById(userId, {
          password: authPassword,
          app_metadata: {
            ...(match && typeof match === "object" && "app_metadata" in match && (match as any).app_metadata && typeof (match as any).app_metadata === "object"
              ? (match as any).app_metadata
              : {}),
            access_scope: "aluno",
          },
          user_metadata: {
            lead_id: leadId,
            student_phone_digits: phoneDigits || null,
            full_name: fullName,
            origin: "aluno_matricula_recorrente",
          },
        });
      } catch {}
    } else {
      const { data } = await admin.auth.admin.createUser({
        email,
        password: authPassword,
        email_confirm: true,
        phone: phoneDigits ? `+${phoneDigits}` : undefined,
        phone_confirm: true,
        user_metadata: {
          lead_id: leadId,
          student_phone_digits: phoneDigits || null,
          full_name: fullName,
          origin: "aluno_matricula_recorrente",
        },
        app_metadata: {
          access_scope: "aluno",
        },
      });
      userId = (data as any)?.user?.id ? String((data as any).user.id) : null;
      created = !!userId;
    }
  } catch (e) {
    try {
      await appendHistoryEvent({
        leadId,
        eventType: "student_auth_user_creation_failed",
        title: "Falha ao criar usuário Painel do Aluno",
        details: {
          error: e instanceof Error ? e.message : String(e),
          email,
        },
        actorType: "system",
      });
    } catch {}
    return { ok: false, created: false, userId: null, email };
  }

  if (userId) {
    try {
      const leadPatch: Record<string, unknown> = {
        auth_user_id: userId,
        updated_at: new Date().toISOString(),
      };
      if (
        studentEmailFromLead &&
        !String((lead as any)?.email ?? "").trim()
      ) {
        leadPatch.email = studentEmailFromLead;
      }
      await admin
        .from("atendimento_leads")
        .update(leadPatch)
        .eq("id", String(leadId));
    } catch {}
    try {
      const { data: profile } = await admin
        .from("profiles")
        .select("user_id, access_scope, email, nome")
        .eq("user_id", String(userId))
        .maybeSingle();
      if ((profile as any)?.user_id) {
        await admin
          .from("profiles")
          .update({
            access_scope: "aluno",
            email: email,
            nome: fullName,
          })
          .eq("user_id", String(userId));
      } else {
        try {
          await admin.from("profiles").insert({
            user_id: userId,
            access_scope: "aluno",
            email,
            nome: fullName,
          });
        } catch (insErr) {
          const code = String((insErr as any)?.code ?? "").trim();
          const msg = String((insErr as any)?.message ?? "").toLowerCase();
          const ignore = code === "42703" || msg.includes("column") && msg.includes("does not exist");
          if (!ignore) {
            try {
              await appendHistoryEvent({
                leadId,
                eventType: "student_auth_profile_insert_failed",
                title: "Falha ao gravar perfil do Painel do Aluno (colunas incompatíveis, ignorar)",
                details: {
                  error: insErr instanceof Error ? insErr.message : String(insErr),
                  user_id: userId,
                },
                actorType: "system",
              });
            } catch {}
          }
        }
      }
      try {
        await appendHistoryEvent({
          leadId,
          eventType: "student_auth_user_created",
          title: "Usuário Painel do Aluno criado",
          details: {
            user_id: userId,
            email,
            phone_digits: phoneDigits || null,
            created,
          },
          actorType: "system",
        });
      } catch {}
    } catch {}
  }
  return { ok: !!userId, created, userId, email };
}

const SUSPECT_MISSING_COLUMNS_BL = [
  "recurring_payment_confirmed_at",
  "recurring_payment_status",
  "payment_confirmed_at",
  "payment_rejected_at",
  "contract_signed_at",
  "contract_pdf_url",
  "recurring_registration_step",
  "contract_status",
  "payment_status",
  "enrollment_number",
  "recurring_class_professor_date",
  "recurring_class_first_class_at",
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

export async function confirmLeadRecurringPayment(params: {
  admin: ReturnType<typeof createSupabaseAdminClient>;
  leadId: string;
  actorType?: "system" | "attendant" | "student";
  attendantEmail?: string | null;
}) {
  const { admin, leadId, actorType = "attendant", attendantEmail = null } = params;
  const { data: lead, error: leadErr } = await admin
    .from("atendimento_leads")
    .select("*")
    .eq("id", String(leadId))
    .maybeSingle();
  if (leadErr || !lead) return { ok: false, error: leadErr?.message ?? "Lead não encontrado." };

  const payStatusNow = String((lead as any).payment_status ?? "").trim().toLowerCase();
  const payConfirmedAtRaw = String((lead as any).payment_confirmed_at ?? "").trim();
  const recurringPayStatusNow = String((lead as any).recurring_payment_status ?? "").trim().toLowerCase();
  const recurringPayConfirmedAtRaw = String((lead as any).recurring_payment_confirmed_at ?? "").trim();
  const alreadyExplicitlyConfirmed = hasLeadConfirmedPaymentForRecurringNotifications(lead);
  const alreadyConfirmed =
    alreadyExplicitlyConfirmed ||
    payStatusNow === "confirmado" ||
    payStatusNow === "matriculado" ||
    recurringPayStatusNow === "confirmado" ||
    Boolean(payConfirmedAtRaw && payConfirmedAtRaw !== "null") ||
    Boolean(recurringPayConfirmedAtRaw && recurringPayConfirmedAtRaw !== "null") ||
    String((lead as any).status ?? "").trim() === "matriculado" ||
    String((lead as any).status ?? "").trim() === "matricula_confirmada" ||
    String((lead as any).funnel_stage ?? "").trim() === "matriculado" ||
    String((lead as any).funnel_stage ?? "").trim() === "matricula_confirmada";
  const now = new Date().toISOString();
  const confirmedAtForPatch =
    recurringPayConfirmedAtRaw ||
    payConfirmedAtRaw ||
    now;
  const patch: any = {
    payment_status: "confirmado",
    payment_confirmed_at: confirmedAtForPatch,
    recurring_payment_status: "confirmado",
    recurring_payment_confirmed_at: confirmedAtForPatch,
    updated_at: now,
  };
  const currentStage = String((lead as any).funnel_stage ?? "");
  const currentStatus = String((lead as any).status ?? "");
  const stageIdx = ATENDIMENTO_STAGE_ORDER.indexOf(
    currentStage as (typeof ATENDIMENTO_STAGE_ORDER)[number],
  );
  const statusIdx = ATENDIMENTO_STATUS_ORDER.indexOf(
    currentStatus as (typeof ATENDIMENTO_STATUS_ORDER)[number],
  );
  const targetStageIdx = ATENDIMENTO_STAGE_ORDER.indexOf("matriculado");
  const targetStatusIdx = ATENDIMENTO_STATUS_ORDER.indexOf("matriculado");
  if (targetStageIdx >= 0 && (stageIdx < 0 || stageIdx < targetStageIdx)) {
    patch.funnel_stage = "matriculado";
  }
  if (targetStatusIdx >= 0 && (statusIdx < 0 || statusIdx < targetStatusIdx)) {
    patch.status = "matriculado";
  }

  let applied = false;
  const runPatch = async (p: any) => {
    const { error } = await admin
      .from("atendimento_leads")
      .update(p)
      .eq("id", String(leadId));
    if (!error) {
      applied = true;
      return { ok: true };
    }
    const code = String((error as any)?.code ?? "").trim();
    if (code === "42703" || extractUndefinedColumnName((error as any)?.message) !== null) {
      const stripped = stripUndefinedColumnFromPatch(p, error);
      if (stripped.next) {
        if (Object.keys(stripped.next).length === 0) {
          applied = true;
          return { ok: true };
        }
        return runPatch(stripped.next);
      }
    }
    return { ok: false, error };
  };

  try {
    if (!alreadyConfirmed) {
      await appendHistoryEvent({
        leadId,
        eventType: "recurring_payment_confirmed",
        title: "Pagamento marcado como Sim (confirmado)",
        details: {
          enrollment_number: (lead as any).enrollment_number || null,
          confirmed_at: now,
          confirmed_by: attendantEmail || (actorType === "attendant" ? "Atendente painel" : actorType),
          idempotent: false,
        },
        actorType,
      });
    }
  } catch {}

  if (alreadyConfirmed && !alreadyExplicitlyConfirmed) {
    await runPatch(patch);
  }

  if (alreadyConfirmed) {
    try {
      await ensureStudentAuthUserCreatedForLead({ admin, leadId, lead });
    } catch {}
    return {
      ok: true,
      confirmed_at: recurringPayConfirmedAtRaw || payConfirmedAtRaw || now,
      idempotent: true,
    };
  }

  const patchRes = await runPatch(patch);
  if (!patchRes.ok && !applied) {
    return { ok: false, error: (patchRes as any).error?.message ?? "Falha ao atualizar lead." };
  }

  try {
    const fullName = String((lead as any).full_name ?? "").trim();
    const firstName = fullName.split(/\s+/)[0] || fullName || "Aluno";
    const weekdayLabel =
      String((lead as any).recurring_class_weekday_label ?? (lead as any).recurring_class_weekday ?? "").trim() || "-";
    const timeLabel =
      String((lead as any).recurring_class_lead_time ?? (lead as any).recurring_class_professor_time ?? "").trim() || "-";
    await sendAtendimentoWhatsAppText({
      phone: EXPERIMENTAL_CLASS_REGISTERED_ATTENDANT_NOTIFICATION_PHONE,
      message: buildRecurringClassPostEnrollmentRegisteredAttendantNotification(
        firstName,
        weekdayLabel,
        timeLabel,
      ),
    });
    await appendHistoryEvent({
      leadId,
      eventType: "recurring_class_registered_attendant_post_enrollment_notification_sent",
      title: "Notificação de nova matrícula enviada ao atendente cadastrado",
      details: {
        phone: EXPERIMENTAL_CLASS_REGISTERED_ATTENDANT_NOTIFICATION_PHONE,
        aluno: fullName || null,
        dia_aula: weekdayLabel,
        horario_aula: timeLabel,
        triggered_from: "panel_payment_confirmation",
        confirmed_by: attendantEmail || (actorType === "attendant" ? "Atendente painel" : actorType),
      },
      actorType: "system",
    });
  } catch (error) {
    try {
      const fullName = String((lead as any).full_name ?? "").trim();
      const weekdayLabel =
        String((lead as any).recurring_class_weekday_label ?? (lead as any).recurring_class_weekday ?? "").trim() || "-";
      const timeLabel =
        String((lead as any).recurring_class_lead_time ?? (lead as any).recurring_class_professor_time ?? "").trim() || "-";
      await appendHistoryEvent({
        leadId,
        eventType: "recurring_class_registered_attendant_post_enrollment_notification_failed",
        title: "Falha ao enviar notificação de nova matrícula ao atendente cadastrado",
        details: {
          phone: EXPERIMENTAL_CLASS_REGISTERED_ATTENDANT_NOTIFICATION_PHONE,
          aluno: fullName || null,
          dia_aula: weekdayLabel,
          horario_aula: timeLabel,
          triggered_from: "panel_payment_confirmation",
          error: error instanceof Error ? error.message : String(error),
        },
        actorType: "system",
      });
    } catch {}
  }

  try {
    await ensureStudentAuthUserCreatedForLead({
      admin,
      leadId,
      lead,
    });
  } catch {}

  try {
    const fullName = String((lead as any).full_name ?? "").trim();
    const firstName = fullName.split(/\s+/)[0] || fullName || null;
    const studentPhone = String((lead as any).phone ?? (lead as any)?.telefone ?? "").trim();
    const phoneDigits = studentPhone.replace(/\D/g, "").trim();
    let dashboardLink = EXPERIMENTAL_CLASS_DEFAULT_STUDENT_DASHBOARD_LINK;
    if (phoneDigits.length >= 10) {
      try {
        const sp = new URLSearchParams();
        sp.set("telefone", phoneDigits);
        if (typeof leadId === "string" && leadId) sp.set("id", leadId);
        dashboardLink = `${EXPERIMENTAL_CLASS_DEFAULT_STUDENT_DASHBOARD_LINK.replace(/\/$/, "")}?${sp.toString()}`;
      } catch {}
    }
    const studentMsg = buildRecurringPaymentConfirmedStudentWelcomeMessage(firstName, dashboardLink);
    let resolvedConversationId: string | null = null;
    try {
      const { data: convs } = await admin
        .from("atendimento_conversations")
        .select("id")
        .eq("lead_id", String(leadId))
        .order("created_at", { ascending: false })
        .limit(1);
      const found = convs?.[0] ?? null;
      if (found?.id) resolvedConversationId = String(found.id).trim();
    } catch {}
    if (studentPhone && phoneDigits.length >= 10) {
      try {
        await sendAtendimentoWhatsAppText({
          phone: studentPhone,
          message: studentMsg,
          baseUrl: undefined as any,
          admin,
          conversationId: resolvedConversationId,
          allowNoInbound: true,
        });
        try {
          await appendHistoryEvent({
            leadId,
            eventType: "recurring_payment_confirmed_welcome_whatsapp_sent",
            title: "Notificação de boas-vindas enviada (pagamento confirmado)",
            details: {
              enrollment_number: (lead as any).enrollment_number || null,
              student_phone: studentPhone,
              dashboard_link: dashboardLink,
            },
            actorType: "system",
          });
        } catch {}
      } catch (e) {
        try {
          await appendHistoryEvent({
            leadId,
            eventType: "recurring_payment_confirmed_welcome_whatsapp_failed",
            title: "Falha ao enviar notificação de boas-vindas",
            details: {
              error: e instanceof Error ? e.message : String(e),
              student_phone: studentPhone,
              dashboard_link: dashboardLink,
            },
            actorType: "system",
          });
        } catch {}
      }
    }
  } catch (outerE) {
    try {
      const studentPhone = String((lead as any).phone ?? (lead as any)?.telefone ?? "").trim();
      await appendHistoryEvent({
        leadId,
        eventType: "recurring_payment_confirmed_welcome_whatsapp_failed",
        title: "Falha ao enviar notificação de boas-vindas",
        details: {
          error: outerE instanceof Error ? outerE.message : String(outerE),
          student_phone: studentPhone || null,
        },
        actorType: "system",
      });
    } catch {}
  }

  return { ok: true, confirmed_at: now };
}

export async function rejectLeadRecurringPayment(params: {
  admin: ReturnType<typeof createSupabaseAdminClient>;
  leadId: string;
  reason?: string | null;
  actorType?: "system" | "attendant";
  attendantEmail?: string | null;
}) {
  const { admin, leadId, reason = null, actorType = "attendant", attendantEmail = null } = params;
  const { data: lead, error: leadErr } = await admin
    .from("atendimento_leads")
    .select("*")
    .eq("id", String(leadId))
    .maybeSingle();
  if (leadErr || !lead) return { ok: false, error: leadErr?.message ?? "Lead não encontrado." };

  const payStatusNow = String((lead as any).payment_status ?? "").trim().toLowerCase();
  const payConfirmedAtRaw = String((lead as any).payment_confirmed_at ?? "").trim();
  const payRejectedAtRaw = String((lead as any).payment_rejected_at ?? "").trim();
  const alreadyConfirmed =
    payStatusNow === "confirmado" ||
    payStatusNow === "matriculado" ||
    Boolean(payConfirmedAtRaw && payConfirmedAtRaw !== "null") ||
    String((lead as any).status ?? "").trim() === "matriculado" ||
    String((lead as any).status ?? "").trim() === "matricula_confirmada" ||
    String((lead as any).funnel_stage ?? "").trim() === "matriculado" ||
    String((lead as any).funnel_stage ?? "").trim() === "matricula_confirmada";
  const alreadyRejected =
    !alreadyConfirmed &&
    (payStatusNow === "nao_realizado" ||
      Boolean(payRejectedAtRaw && payRejectedAtRaw !== "null") ||
      String((lead as any).status ?? "").trim() === "pagamento_nao_realizado" ||
      String((lead as any).funnel_stage ?? "").trim() === "pagamento_nao_realizado");

  if (alreadyConfirmed) {
    return {
      ok: false,
      blocked: true,
      error: "Pagamento já foi confirmado anteriormente e não pode ser alterado.",
    };
  }

  if (alreadyRejected) {
    return {
      ok: true,
      idempotent: true,
      rejected_at: payRejectedAtRaw || new Date().toISOString(),
    };
  }

  const now = new Date().toISOString();
  const patch: any = {
    payment_status: "nao_realizado",
    payment_rejected_at: now,
    updated_at: now,
  };
  const currentStage = String((lead as any).funnel_stage ?? "");
  const currentStatus = String((lead as any).status ?? "");
  const stageIdx = ATENDIMENTO_STAGE_ORDER.indexOf(
    currentStage as (typeof ATENDIMENTO_STAGE_ORDER)[number],
  );
  const statusIdx = ATENDIMENTO_STATUS_ORDER.indexOf(
    currentStatus as (typeof ATENDIMENTO_STATUS_ORDER)[number],
  );
  const targetStageIdx = ATENDIMENTO_STAGE_ORDER.indexOf("pagamento_nao_realizado");
  const targetStatusIdx = ATENDIMENTO_STATUS_ORDER.indexOf("pagamento_nao_realizado");
  if (targetStageIdx >= 0 && (stageIdx < 0 || stageIdx < targetStageIdx)) {
    patch.funnel_stage = "pagamento_nao_realizado";
  }
  if (targetStatusIdx >= 0 && (statusIdx < 0 || statusIdx < targetStatusIdx)) {
    patch.status = "pagamento_nao_realizado";
  }

  try {
    await appendHistoryEvent({
      leadId,
      eventType: "recurring_payment_rejected",
      title: "Pagamento marcado como Não (não realizado)",
      details: {
        enrollment_number: (lead as any).enrollment_number || null,
        rejected_at: now,
        rejected_by: attendantEmail || (actorType === "attendant" ? "Atendente painel" : actorType),
        reason: reason ? String(reason).trim() : null,
      },
      actorType,
    });
  } catch {}

  const runPatch = async (p: any): Promise<{ ok: boolean; error?: any }> => {
    const { error } = await admin
      .from("atendimento_leads")
      .update(p)
      .eq("id", String(leadId));
    if (!error) return { ok: true };
    const code = String((error as any)?.code ?? "").trim();
    if (code === "42703" || extractUndefinedColumnName((error as any)?.message) !== null) {
      const stripped = stripUndefinedColumnFromPatch(p, error);
      if (stripped.next) {
        if (Object.keys(stripped.next).length === 0) return { ok: true };
        return runPatch(stripped.next);
      }
    }
    return { ok: false, error };
  };
  const patchRes = await runPatch(patch);
  if (!patchRes.ok) {
    return { ok: false, error: (patchRes as any).error?.message ?? "Falha ao atualizar lead." };
  }
  return { ok: true, rejected_at: now };
}

export async function triggerRecurringPaymentIntentIfNeeded(params: {
  admin: ReturnType<typeof createSupabaseAdminClient>;
  leadId: string;
  triggeredFrom:
    | "contract_finalize_step6_entry"
    | "contract_finalize_finalizar_matricula"
    | "draft_step6_entry"
    | "whatsapp_bot_contract_signed";
  enrollmentNumber?: string | null;
}) {
  const { admin, leadId, triggeredFrom } = params;
  let enrollmentNumber = String(params.enrollmentNumber ?? "").trim() || null;

  const { data: lead, error: leadErr } = await admin
    .from("atendimento_leads")
    .select("*")
    .eq("id", String(leadId))
    .maybeSingle();
  if (leadErr || !lead) return { ok: false, error: leadErr?.message ?? "Lead não encontrado." };

  const paymentStatusRaw = String((lead as any)?.payment_status ?? "").trim().toLowerCase();
  const paymentAlreadyResolved =
    paymentStatusRaw === "pendente_confirmacao" ||
    paymentStatusRaw === "nao_realizado" ||
    paymentStatusRaw === "confirmado";

  if (!enrollmentNumber) {
    enrollmentNumber = String((lead as any)?.enrollment_number ?? "").trim() || null;
  }
  if (!enrollmentNumber) {
    try {
      const { data: histRows } = await admin
        .from("atendimento_history_events")
        .select("id, event_type, details, created_at")
        .eq("lead_id", String(leadId))
        .eq("event_type", "enrollment_number_generated")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle() as any;
      if (histRows && histRows != null && typeof (histRows as any)?.details === "object" && (histRows as any).details != null) {
        const maybeEnroll = String(((histRows as any).details as any)?.enrollment_number ?? "").trim();
        if (maybeEnroll) enrollmentNumber = maybeEnroll;
      }
    } catch {}
  }

  if (paymentAlreadyResolved) {
    return {
      ok: true,
      skipped: true,
      reason: "pagamento_ja_resolvido",
      current_payment_status: paymentStatusRaw,
    };
  }

  const now = new Date().toISOString();
  const currentStage = String((lead as any)?.funnel_stage ?? "");
  const currentStatus = String((lead as any)?.status ?? "");
  const stageIdx = ATENDIMENTO_STAGE_ORDER.indexOf(
    currentStage as (typeof ATENDIMENTO_STAGE_ORDER)[number],
  );
  const statusIdx = ATENDIMENTO_STATUS_ORDER.indexOf(
    currentStatus as (typeof ATENDIMENTO_STATUS_ORDER)[number],
  );
  const targetStage = "pagamento_pendente_confirmacao" as const;
  const targetStatus = "pagamento_pendente_confirmacao" as const;
  const targetStageIdx = ATENDIMENTO_STAGE_ORDER.indexOf(targetStage);
  const targetStatusIdx = ATENDIMENTO_STATUS_ORDER.indexOf(targetStatus);

  const patch: any = {
    payment_status: "pendente_confirmacao",
    payment_confirmed_at: null,
    payment_rejected_at: null,
    updated_at: now,
  };
  if (targetStageIdx >= 0 && (stageIdx < 0 || stageIdx < targetStageIdx)) {
    patch.funnel_stage = targetStage;
  }
  if (targetStatusIdx >= 0 && (statusIdx < 0 || statusIdx < targetStatusIdx)) {
    patch.status = targetStatus;
  }
  if (enrollmentNumber) {
    patch.enrollment_number = enrollmentNumber;
  }

  try {
    await appendHistoryEvent({
      leadId,
      eventType: "recurring_payment_intent_registered",
      title: "Intenção de pagamento registrada (pagamento pendente)",
      details: {
        enrollment_number: enrollmentNumber || null,
        triggered_from: triggeredFrom,
        pending_since: now,
      },
      actorType: "system",
    });
  } catch {}

  const runPatch = async (p: any): Promise<{ ok: boolean; error?: any }> => {
    const { error } = await admin
      .from("atendimento_leads")
      .update(p)
      .eq("id", String(leadId));
    if (!error) return { ok: true };
    const code = String((error as any)?.code ?? "").trim();
    if (code === "42703" || extractUndefinedColumnName((error as any)?.message) !== null) {
      const stripped = stripUndefinedColumnFromPatch(p, error);
      if (stripped.next) {
        if (Object.keys(stripped.next).length === 0) return { ok: true };
        return runPatch(stripped.next);
      }
    }
    return { ok: false, error };
  };
  const patchRes = await runPatch(patch);
  if (!patchRes.ok) {
    return { ok: false, error: (patchRes as any).error?.message ?? "Falha ao atualizar lead." };
  }

  try {
    const { count: alreadySent } = await admin
      .from("atendimento_history_events")
      .select("id", { count: "exact", head: true })
      .eq("lead_id", leadId)
      .eq("event_type", "attendant_payment_pending_confirmation_sent");
    if (!alreadySent || alreadySent <= 0) {
      const attendantMsg = buildRecurringPaymentPendingConfirmationAttendantNotification(
        String((lead as any)?.full_name ?? null),
        enrollmentNumber || null,
      );
      await sendAtendimentoWhatsAppText({
        phone: ATENDIMENTO_DAILY_SUMMARY_PHONE,
        message: attendantMsg,
      });
      try {
        await appendHistoryEvent({
          leadId,
          eventType: "attendant_payment_pending_confirmation_sent",
          title: "Notificação atendente: Pagamento pendente enviada",
          details: {
            enrollment_number: enrollmentNumber || null,
            attendant_phone: ATENDIMENTO_DAILY_SUMMARY_PHONE,
            triggered_from: triggeredFrom,
          },
          actorType: "system",
        });
      } catch {}
    }
  } catch {}

  try {
    const { data: conversations } = await admin
      .from("atendimento_conversations")
      .select("id")
      .eq("lead_id", String(leadId))
      .eq("channel", "whatsapp")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if ((conversations as any)?.id) {
      try {
        await syncConversationPreview({
          conversationId: String((conversations as any).id),
        });
      } catch {}
    }
  } catch {}

  return {
    ok: true,
    triggered: true,
    enrollment_number: enrollmentNumber,
    pending_since: now,
  };
}
