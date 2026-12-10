export type Locale = "en" | "nl";
export type AutomationState = "auto" | "human";
export type CaseQueue = "intake" | "operations" | "payroll" | "safety" | "restricted_welfare";
export type CaseState = "open" | "claimed" | "waiting" | "resolved";

export interface StaffPersona {
  actor: string;
  name: string;
  role_en: string;
  role_nl: string;
  allowedQueues: CaseQueue[];
}

export interface CaseRecord {
  case_id: string;
  conversation_id: string;
  sup_id: string;
  queue: CaseQueue;
  visibility: "queue" | "restricted";
  severity: "routine" | "time_sensitive" | "urgent";
  state: CaseState;
  assignee: string | null;
  version: number;
  next_update_due: string | null;
  reopen_count: number;
  created_at: string;
  updated_at: string;
}

export interface TimelineItem {
  id: string;
  type: "worker" | "reply" | "staff_simulated" | "note_simulated" | "audit";
  at: string;
  title: string;
  body: string;
  badge?: string;
  simulated?: boolean;
  redacted?: boolean;
}

export interface ConversationSummary {
  conversation_id: string;
  worker_ref: string;
  worker: {
    name: string;
    locale: Locale;
    site: string;
    shift: string;
  };
  automation_state: AutomationState;
  automation_version: number;
  first_contact_disclosed_at: string | null;
  last_inbound_at: string | null;
  within_24h_window: boolean;
  cases: CaseRecord[];
  hidden_restricted_cases: number;
  pending_replies_count: number;
  timeline: TimelineItem[];
}

export interface AuditRecord {
  audit_id: string;
  environment: string;
  entity_kind: string;
  entity_id: string;
  action: string;
  actor: string;
  revision: number | null;
  at: string;
}

export interface WorkspacePayload {
  persona: StaffPersona;
  personas: StaffPersona[];
  automation_control: {
    environment: string;
    automation_enabled: boolean;
    version: number;
    updated_by: string;
    updated_at: string;
  };
  stats: {
    events_total: number;
    conversations_total: number;
    cases_visible: number;
    cases_restricted_hidden: number;
    replies_total: number;
    replies_pending: number;
  };
  has_last_payload: boolean;
  last_payload_label: string | null;
  conversations: ConversationSummary[];
  audits: AuditRecord[];
}
