// Forma del estado que se guarda como JSON por barbería. Solo para el chequeo de tipos:
// no se carga en tiempo de ejecución. Úsalo en JSDoc con `import('./types').Shop`.

export interface Service {
  id: string;
  name: string;
  minutes: number;
  /** Precio en pesos; null o ausente si no se publica. */
  price?: number | null;
}

export interface Chair {
  id: string;
  name: string;
  specialty?: string;
  /** Hora (ms) hasta la que el sillón está en pausa. */
  pausedUntil?: number;
}

export interface Ticket {
  id: string;
  /** Token secreto del cliente; vacío después de borrar sus datos. */
  token: string;
  name: string;
  phone: string;
  minutes: number;
  serviceId: string;
  /** null = el primero disponible. */
  chairId?: string | null;
  joined: number;
  firstVisit?: boolean;
  extra?: number;
  note?: string;
  soonNotified?: boolean;
  /** Hora en que el cliente avisó que va en camino. */
  onWay?: number;
  calledAt?: number;
  deadline?: number;
  started?: number;
}

export type NoticeStatus = 'pending' | 'sending' | 'sent' | 'manual';

export interface Notice {
  /** `<ticket id>:<kind>` */
  id: string;
  kind: 'soon' | 'called';
  barber?: string;
  phone: string;
  name: string;
  created: number;
  status: NoticeStatus;
}

export interface HistoryEntry {
  /** Puede faltar en turnos antiguos sin sillón asignado. */
  chairId?: string | null;
  firstVisit: boolean;
  serviceId: string;
  serviceName: string | null;
  price: number | null;
  outcome: 'served' | 'no-show' | 'left';
  at: number;
  waitMinutes: number | null;
  started: number | null;
  minutes: number;
  /** Si el cliente había avisado que iba en camino. Falta en entradas anteriores a esa función. */
  onWay?: boolean;
  /** Ausencia que el barbero mandó al final de la fila: la persona sí se presentó, tarde. */
  back?: boolean;
}

export interface QueueEvent {
  outcome: 'pause' | 'resume' | 'reorder' | 'reassign';
  chairId?: string | null;
  at: number;
}

export interface Hours {
  enabled: boolean;
  from: string;
  to: string;
  days: number[];
}

export interface Shop {
  slug: string;
  name: string;
  revision: number;
  address: string;
  mapsUrl: string;
  payments: string[];
  phone: string;
  open: boolean;
  onboarded: boolean;
  qrShared: boolean;
  mode: 'shared' | 'individual';
  hours: Hours;
  noShowMinutes: number;
  autoSkip: boolean;
  firstVisitExtra: number;
  firstVisitMessage: string;
  duration: number;
  services: Service[];
  chairs: Chair[];
  queue: Ticket[];
  /** Turno llamado o en curso por sillón. */
  active: Record<string, ActiveTicket>;
  /** Formato anterior a varios sillones; normalize() lo pasa a `active`. */
  current: Ticket | null;
  notices: Notice[];
  history: HistoryEntry[];
  events: QueueEvent[];
}

/** Contexto que api.mjs pasa a cada acción. */
export interface ActionContext {
  admin: boolean;
  token: string;
  revision: number;
  resultToken: string;
}

/** Cuerpo JSON de una acción; cada acción valida los campos que usa. */
export type ActionInput = Record<string, any> & { action?: unknown };

/** Variables de entorno (process.env en Node, env en el Worker). */
export type Env = Record<string, string | undefined>;

type Awaitable<T> = T | Promise<T>;
type RunResult = { meta: { changes: number | bigint } };

/** Subconjunto de D1 que usa repository.mjs; local-db.mjs lo imita con node:sqlite. */
export interface BoundStatement {
  first(): Awaitable<any>;
  all(): Awaitable<{ results: any[] }>;
  run(): Awaitable<RunResult>;
}
export interface Database {
  prepare(sql: string): { bind(...params: unknown[]): BoundStatement };
  batch(statements: BoundStatement[]): Awaitable<RunResult[]>;
}

export type Repository = ReturnType<typeof import('./repository.mjs').repository>;

/** Lectura y escritura con control de revisión del estado de una barbería. */
export interface ShopStore {
  read(): Promise<Shop | null>;
  write(next: Shop, revision: number): Promise<boolean>;
}

/** Turno llamado o en curso: siempre tiene hora de llamada y plazo para presentarse. */
export type ActiveTicket = Ticket & { calledAt: number; deadline: number };

/** El turno propio que ve el cliente: en espera, llamado o en el sillón. */
export interface OwnTicketView {
  status: 'waiting' | 'called' | 'serving';
  /** Solo en espera. */
  position?: number;
  /** Solo en espera: cuántos van delante, contando a quien está en el sillón. */
  ahead?: number;
  /** Solo en espera. */
  range?: [number, number];
  /** Solo llamado o en el sillón: hasta cuándo puede presentarse. */
  deadline?: number;
  chairId?: string | null;
  barber?: string;
  firstVisit?: boolean;
  note?: string;
  firstVisitMessage?: string;
  /** Si el cliente ya avisó que va en camino. */
  onWay?: boolean;
}

/** Lo que recibe la vista del cliente (GET /api/b/:slug/estado). */
export type PublicView = ReturnType<typeof import('./views.mjs').publicView>;
/** Lo que recibe el panel del barbero (GET /api/admin). */
export type AdminView = ReturnType<typeof import('./views.mjs').adminView>;
