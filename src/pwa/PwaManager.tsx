import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { getAutosaveTabId } from '../persistence/autosaveIdentity';
import { useDataStore } from '../stores/useDataStore';
import { useFlowResultStore } from '../stores/useFlowResultStore';
import { useFlowStore } from '../stores/useFlowStore';
import { areFlowResultVersionsCurrent } from '../utils/flowResultFreshness';
import { AutosaveUpdateCoordinator } from './AutosaveUpdateCoordinator';
import styles from './PwaManager.module.css';

type UpdateState = 'idle' | 'saving' | 'error';
type TemperatureDiagnostics = ReturnType<
  typeof useFlowResultStore.getState
>['temperatureDiagnostics'];

function getTemperatureWarningState(
  hasCurrentFlowResult: boolean,
  temperatureDiagnostics: TemperatureDiagnostics,
  resultGraphVersion: number,
  resultDataDbVersion: number,
): { key: string | null; message: string | null } {
  if (!hasCurrentFlowResult || !temperatureDiagnostics || temperatureDiagnostics.converged) {
    return { key: null, message: null };
  }
  const { propagation, coupling } = temperatureDiagnostics;
  const key = `${resultGraphVersion}:${resultDataDbVersion}:${propagation.totalIterationsRun}:${propagation.loops
    .map((loop) => `${loop.componentId}:${loop.reason}:${loop.residual}`)
    .join('|')}`;
  const message =
    propagation.limitReached ||
    coupling.limitReached ||
    propagation.temperatureInputLimitViolations.length > 0
      ? 'Temperature propagation hit a limit. Results may be inaccurate.'
      : 'Temperature propagation did not converge. Results may be inaccurate.';
  return { key, message };
}

async function applyServiceWorkerUpdate(
  worker: ServiceWorker | null | undefined,
  applyingUpdate: { current: boolean },
  coordinator: { current: AutosaveUpdateCoordinator | null },
  setUpdateState: (state: UpdateState) => void,
  setUpdateError: (message: string) => void,
): Promise<void> {
  if (!worker || applyingUpdate.current) return;
  applyingUpdate.current = true;
  setUpdateState('saving');
  setUpdateError('');
  const activeCoordinator = coordinator.current;
  if (!activeCoordinator) {
    applyingUpdate.current = false;
    setUpdateState('error');
    setUpdateError('Could not coordinate saves across open tabs. Reload the page and retry.');
    return;
  }
  try {
    await activeCoordinator.prepareAllTabs();
    worker.postMessage({ type: 'SKIP_WAITING' });
  } catch (error) {
    setUpdateError(
      error instanceof Error ? error.message : 'Could not save the current graph before updating.',
    );
    setUpdateState('error');
  }
  applyingUpdate.current = false;
}

function registerServiceWorker(
  onRegistration: (registration: ServiceWorkerRegistration) => void,
  onWaitingWorker: (worker: ServiceWorker) => void,
): () => void {
  let disposed = false;
  let hadController = Boolean(navigator.serviceWorker.controller);
  let hasReloaded = false;
  let currentRegistration: ServiceWorkerRegistration | null = null;
  let updateInterval: number | undefined;
  let updateFoundHandler: (() => void) | null = null;
  let installingStateChange: { target: ServiceWorker; handler: () => void } | null = null;

  const checkForUpdate = () => {
    if (navigator.onLine && currentRegistration) {
      void currentRegistration.update().catch(() => undefined);
    }
  };
  window.addEventListener('online', checkForUpdate);

  const checkWaitingWorker = () => {
    if (currentRegistration?.waiting && hadController) {
      onWaitingWorker(currentRegistration.waiting);
    }
  };

  void navigator.serviceWorker
    .register('/sw.js')
    .then((registered) => {
      if (disposed) return;
      currentRegistration = registered;
      onRegistration(registered);
      checkWaitingWorker();

      updateFoundHandler = () => {
        const installing = registered.installing;
        if (!installing) return;
        const handler = () => {
          if (installing.state === 'installed' && navigator.serviceWorker.controller) {
            checkWaitingWorker();
          }
        };
        installing.addEventListener('statechange', handler);
        installingStateChange = { target: installing, handler };
      };
      registered.addEventListener('updatefound', updateFoundHandler);

      updateInterval = window.setInterval(checkForUpdate, 60 * 60 * 1000);
    })
    .catch((error: unknown) => {
      console.error('Failed to register the offline app service worker:', error);
    });

  const handleControllerChange = () => {
    if (hadController && !hasReloaded) {
      hasReloaded = true;
      window.location.reload();
    }
    hadController = true;
  };
  navigator.serviceWorker.addEventListener('controllerchange', handleControllerChange);

  return () => {
    disposed = true;
    window.removeEventListener('online', checkForUpdate);
    if (updateInterval !== undefined) window.clearInterval(updateInterval);
    navigator.serviceWorker.removeEventListener('controllerchange', handleControllerChange);
    if (currentRegistration && updateFoundHandler) {
      currentRegistration.removeEventListener('updatefound', updateFoundHandler);
    }
    if (installingStateChange) {
      installingStateChange.target.removeEventListener(
        'statechange',
        installingStateChange.handler,
      );
    }
  };
}

export function PwaManager() {
  const [updateState, setUpdateState] = useState<UpdateState>('idle');
  const [updateError, setUpdateError] = useState('');
  const [visibleTemperatureWarningKey, setVisibleTemperatureWarningKey] = useState<string | null>(
    null,
  );
  const [registration, setRegistration] = useState<ServiceWorkerRegistration | null>(null);
  const applyingUpdate = useRef(false);
  const coordinator = useRef<AutosaveUpdateCoordinator | null>(null);
  const graphVersion = useFlowStore((state) => state.graphVersion);
  const resultGraphVersion = useFlowResultStore((state) => state.graphVersion);
  const resultDataDbVersion = useFlowResultStore((state) => state.dataDbVersion);
  const temperatureDiagnostics = useFlowResultStore((state) => state.temperatureDiagnostics);
  const dataDbVersion = useDataStore((state) => state.dbVersion);
  const hasCurrentFlowResult = areFlowResultVersionsCurrent(
    resultGraphVersion,
    resultDataDbVersion,
    graphVersion,
    dataDbVersion,
  );
  const { key: temperatureWarningKey, message: temperatureWarningMessage } =
    getTemperatureWarningState(
      hasCurrentFlowResult,
      temperatureDiagnostics,
      resultGraphVersion,
      resultDataDbVersion,
    );

  const applyUpdate = useCallback(async (worker?: ServiceWorker | null) => {
    await applyServiceWorkerUpdate(
      worker,
      applyingUpdate,
      coordinator,
      setUpdateState,
      setUpdateError,
    );
  }, []);

  useEffect(() => {
    if (!temperatureWarningKey) return;

    const showTimeoutId = window.setTimeout(
      () => setVisibleTemperatureWarningKey(temperatureWarningKey),
      0,
    );
    const hideTimeoutId = window.setTimeout(() => setVisibleTemperatureWarningKey(null), 8000);
    return () => {
      window.clearTimeout(showTimeoutId);
      window.clearTimeout(hideTimeoutId);
    };
  }, [temperatureWarningKey]);

  useEffect(() => {
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;

    try {
      coordinator.current = new AutosaveUpdateCoordinator(getAutosaveTabId());
    } catch (error) {
      console.warn('Could not initialize cross-tab update coordination:', error);
    }

    const teardown = registerServiceWorker(setRegistration, (worker) => {
      void applyUpdate(worker);
    });

    return () => {
      teardown();
      coordinator.current?.dispose();
      coordinator.current = null;
    };
  }, [applyUpdate]);

  const showUpdateStatus = import.meta.env.PROD && updateState !== 'idle';
  const showTemperatureToast =
    temperatureWarningKey !== null && visibleTemperatureWarningKey === temperatureWarningKey;
  if (!showUpdateStatus && !showTemperatureToast) return null;

  return (
    <aside className={styles.notifications} aria-live="polite">
      {showTemperatureToast && temperatureWarningMessage && (
        <div className={`${styles.status} ${styles.temperatureWarning}`} role="status">
          <AlertTriangle size={16} aria-hidden="true" />
          <span>{temperatureWarningMessage}</span>
        </div>
      )}
      {showUpdateStatus && (
        <div className={styles.status}>
          {updateState === 'saving' && <span>Saving your graph before applying an update…</span>}
          {updateState === 'error' && (
            <>
              <span>Update waiting. {updateError}</span>
              <button
                type="button"
                onClick={() => void applyUpdate(registration?.waiting)}
                disabled={!registration?.waiting}
              >
                Retry update
              </button>
            </>
          )}
        </div>
      )}
    </aside>
  );
}
