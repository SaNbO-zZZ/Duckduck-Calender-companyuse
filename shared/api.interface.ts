export type RegistrationKind = 'leave' | 'late' | 'early';
export interface CalendarConfig { hrUserId: string; serverTime: number; }
export interface CalendarPerson { id: string; name: string; avatar?: string; }
export interface CalendarEvent { id: string; userIds: string[]; type: string; start: number; end: number; }
export interface Holiday { date: string; name: string; type: string; }
export interface CalendarData {
  partial?: boolean;
  events: CalendarEvent[];
  /** All notices overlapping the current Beijing date; clients resolve exact-time presence. */
  todayEvents: CalendarEvent[];
  activeEvents: CalendarEvent[];
  people: CalendarPerson[];
  /** @deprecated Historical all-day set. Do not use for current presence. */
  todayUserIds: string[];
  holidays: Holiday[];
  birthdays: Array<{ date: string; userId: string; name: string; avatar?: string }>;
  serverTime: number;
}
export interface RegistrationRequest { requestKey: string; kind: RegistrationKind; mentorId: string; leaveType: string; start: string; end: string; arrivalTime: string; arrivalDate?: string; }
export interface RegistrationResult { recorded: boolean; recordId: string | null; notifications: 'sent' | 'sending' | 'pending_review'; processing: boolean; message: string; }
export interface WeatherData {
  available: boolean;
  scene: string;
  description: string;
  temperature: number | null;
  cloud: number;
  cloudCover: number;
  precipType: 'rain' | 'snow' | 'none';
  precipLevel: number;
  windLevel: number;
  windSpeed: number;
  windFrom: number;
  windDir: 1 | -1;
  sunrise: string;
  sunset: string;
  validTime: string;
  updatedAt: string;
  source: string;
}
export interface RegistrationStatus { result: RegistrationResult | null; }
export interface CompanyNoticePreview { recipientCount: number; title: string; content: string; }
export interface CompanyNoticeResult {
  expected: number;
  accepted: number;
  needsReview: number;
  message: string;
}