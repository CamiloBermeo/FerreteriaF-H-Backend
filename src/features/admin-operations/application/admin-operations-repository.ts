import type {
  AdminDashboardDto,
  AdminSettingsDto,
  DashboardRange,
} from '../domain/admin-operations.js';

export interface AdminOperationsRepository {
  getSettings(): Promise<AdminSettingsDto>;
  saveSettings(input: AdminSettingsDto): Promise<AdminSettingsDto>;
  getDashboard(range: DashboardRange, now: Date): Promise<AdminDashboardDto>;
}
