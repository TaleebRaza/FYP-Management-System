import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ShowDialog } from '../../../app/_components/PortalDialog';
import type { AdminOverviewSummary, AdminReportsData } from '../adminDashboardTypes';
import type {
  ProjectRatingCategoryKey,
  ProjectRatingRound,
  ProjectRatingsExportFilters,
} from '../../../config/projectRatings';
import {
  buildCsv,
  buildReportHtml,
  downloadBlob,
  downloadTextFile,
  REPORT_OPTIONS,
  toReportRows,
  type ReportOption,
} from '../AdminReports';
import {
  getAdminOverviewSummary,
  getAdminReports,
  getProjectRatingsExport,
} from '../api/adminDashboardApi';

const DEFAULT_RATING_EXPORT_FILTERS: ProjectRatingsExportFilters = {
  round: 'proposal',
  minimums: { projectIdea: 0, technicalMerit: 0, documentationQuality: 0 },
};

export function useAdminReports(showDialog: ShowDialog, overviewVisible = true) {
  const [isOpen, setIsOpen] = useState(false);
  const [data, setData] = useState<AdminReportsData | null>(null);
  const reportCache = useRef(new Map<ReportOption['id'], AdminReportsData>());
  const reportRequest = useRef<AbortController | null>(null);
  const [summary, setSummary] = useState<AdminOverviewSummary | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isSummaryLoading, setIsSummaryLoading] = useState(true);
  const [summaryError, setSummaryError] = useState(false);
  const [selectedReportId, selectReportId] =
    useState<ReportOption['id']>('studentsPerSupervisor');
  const [ratingExportFilters, setRatingExportFilters] = useState(DEFAULT_RATING_EXPORT_FILTERS);
  const [isDownloadingRatings, setIsDownloadingRatings] = useState(false);

  const selectedReport = useMemo(
    () =>
      REPORT_OPTIONS.find((report) => report.id === selectedReportId) ||
      REPORT_OPTIONS[0],
    [selectedReportId]
  );

  const rows = useMemo(
    () => toReportRows(data, selectedReportId),
    [data, selectedReportId]
  );

  const loadReports = useCallback(async (reportId: ReportOption['id']) => {
    reportRequest.current?.abort();
    const controller = new AbortController();
    reportRequest.current = controller;
    setIsLoading(true);
    setData(null);
    try {
      const loaded = await getAdminReports(reportId, controller.signal);
      if (controller.signal.aborted) return;
      if (reportId !== 'supervisorLoginCounts') reportCache.current.set(reportId, loaded);
      setData(loaded);
    } catch (error) {
      if (controller.signal.aborted) return;
      console.error('Reports error:', error);
      showDialog({
        title: 'Reports unavailable',
        message:
          'Unable to load report data right now. Please refresh and try again.',
      });
    } finally {
      if (!controller.signal.aborted) setIsLoading(false);
    }
  }, [showDialog]);

  useEffect(() => {
    if (!overviewVisible) return;
    let ignore = false;

    getAdminOverviewSummary()
      .then((loadedSummary) => {
        if (!ignore) {
          setSummary(loadedSummary);
          setSummaryError(false);
        }
      })
      .catch((error) => {
        if (ignore) return;
        setSummaryError(true);
        console.error('Admin overview error:', error);
      })
      .finally(() => {
        if (!ignore) setIsSummaryLoading(false);
      });

    return () => {
      ignore = true;
    };
  }, [overviewVisible]);

  useEffect(() => () => reportRequest.current?.abort(), []);

  const refreshReports = useCallback(() => {
    reportCache.current.clear();
    return loadReports(selectedReportId);
  }, [loadReports, selectedReportId]);

  const setSelectedReportId = useCallback((reportId: ReportOption['id']) => {
    reportRequest.current?.abort();
    selectReportId(reportId);
    const cached = reportCache.current.get(reportId);
    if (cached) {
      setData(cached);
      setIsLoading(false);
    } else {
      void loadReports(reportId);
    }
  }, [loadReports]);

  const openReports = useCallback(async () => {
    setIsOpen(true);
    if (!data && !isLoading) await refreshReports();
    else if (!isLoading && selectedReportId === 'supervisorLoginCounts') await loadReports(selectedReportId);
  }, [data, isLoading, loadReports, refreshReports, selectedReportId]);

  const closeReports = useCallback(() => setIsOpen(false), []);

  const openReportInNewTab = useCallback(() => {
    if (!data) return;

    const html = buildReportHtml(data, selectedReport, rows);
    const reportWindow = window.open('', '_blank');
    if (!reportWindow) {
      showDialog({
        title: 'Popup blocked',
        message:
          'Allow popups for this portal, then click Open Report again. The report is not downloaded or saved.',
      });
      return;
    }

    reportWindow.document.open();
    reportWindow.document.write(html);
    reportWindow.document.close();
    reportWindow.focus();
  }, [data, rows, selectedReport, showDialog]);

  const downloadHtmlReport = useCallback(() => {
    if (!data) return;
    const html = buildReportHtml(data, selectedReport, rows);
    downloadTextFile(html, `${selectedReport.id}-report.html`, 'text/html');
  }, [data, rows, selectedReport]);

  const downloadCsvReport = useCallback(() => {
    const csv = buildCsv(rows, selectedReport.id);
    downloadTextFile(csv, `${selectedReport.id}-report.csv`, 'text/csv');
  }, [rows, selectedReport.id]);

  const setRatingExportRound = useCallback((round: ProjectRatingRound) => {
    setRatingExportFilters((current) => ({ ...current, round }));
  }, []);

  const setRatingExportMinimum = useCallback(
    (category: ProjectRatingCategoryKey, value: number) => {
      setRatingExportFilters((current) => ({
        ...current,
        minimums: { ...current.minimums, [category]: value },
      }));
    },
    []
  );

  const downloadProjectRatings = useCallback(async () => {
    setIsDownloadingRatings(true);
    try {
      const { rows: ratingRows, filename } = await getProjectRatingsExport(
        ratingExportFilters
      );
      const { buildProjectRatingsPdf } = await import(
        '../reports/projectRatingsPdf'
      );
      const blob = await buildProjectRatingsPdf({
        rows: ratingRows,
        filters: ratingExportFilters,
      });
      downloadBlob(blob, filename);
    } catch (error) {
      showDialog({
        title: 'Ratings export failed',
        message: error instanceof Error
          ? error.message
          : 'Unable to download project ratings right now.',
      });
    } finally {
      setIsDownloadingRatings(false);
    }
  }, [ratingExportFilters, showDialog]);

  return {
    isOpen,
    data,
    summary,
    isLoading,
    isSummaryLoading,
    summaryError,
    selectedReportId,
    setSelectedReportId,
    selectedReport,
    rows,
    refreshReports,
    openReports,
    closeReports,
    openReportInNewTab,
    downloadHtmlReport,
    downloadCsvReport,
    ratingExportFilters,
    isDownloadingRatings,
    setRatingExportRound,
    setRatingExportMinimum,
    downloadProjectRatings,
  };
}
