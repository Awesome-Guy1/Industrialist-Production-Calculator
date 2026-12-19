import { useState, useEffect } from 'react';
import {
  ChevronUp,
  ChevronDown,
  ChevronRight,
  Zap,
  TrendingUp,
  AlertTriangle,
  Coins,
  Activity,
  Boxes,
  Ruler,
} from 'lucide-react';
import { useUIStore } from '../../stores/useUIStore';
import { useFlowStore } from '../../stores/useFlowStore';
import { useFlowResultStore } from '../../stores/useFlowResultStore';
import { useDataStore } from '../../stores/useDataStore';
import { useGlobalSettingsStore } from '../../stores/useGlobalSettingsStore';
import {
  GAME_VERSIONS,
  GAME_MONTHS,
  type GameDifficulty,
  type GameMonth,
} from '../../types/globalSettings';
import type { GameVersion } from '../../data/gameVersions';
import {
  getDifficultyOptionsForVersion,
  getDifficultyRulesForVersion,
} from '../../data/versionManifest';
import { resolveActiveRecipe } from '../../data/lookup';
import { useDashboardStore, initDashboardStore } from '../../stores/useDashboardStore';
import { isGroupNode, isRecipeNode } from '../../types/nodes';
import {
  formatCurrency,
  formatPower,
  formatPollution,
  formatDiagnosticQuantity,
  formatMachineCount,
  formatMachineSpace,
} from '../../utils/unitFormatting';
import {
  formatThermalLoopDiagnostic,
  formatTemperatureInputLimitViolation,
} from '../../utils/temperatureDiagnostics';
import { toggleSetValue } from '../../utils/setToggle';
import { areFlowResultVersionsCurrent } from '../../utils/flowResultFreshness';
import { VirtualList } from '../shared/VirtualList';
import { ValidatedNumberInput } from '../shared/ValidatedNumberInput';
import {
  canPerformTutorialAction,
  completeTutorialAction,
  isTutorialActive,
} from '../../stores/useTutorialStore';
import styles from './DashboardPanels.module.css';
import { getCanvasAdapter, getCanvasNodeCenter } from '../../canvas/canvasAdapterApi';
import { isAppConnectionValid } from '../../canvas/connectionValidation';
import { addProductVersionLabel } from '../../utils/productVersionLabel';
import { requiresManualRecipeNodeVersionUpdate } from '../../utils/recipeNodeVersion';

interface DiagnosticVirtualItem {
  key: string;
  type: 'header' | 'node';
  productId: string;
  gameVersion: GameVersion;
  productName: string;
  rate: number;
  nodeId?: string;
  nodeName?: string;
  voidable?: boolean;
  isExpanded?: boolean;
}

interface DiagnosticListProps {
  items: DiagnosticVirtualItem[];
  emptyMessage: string;
  status: 'deficiency' | 'excess';
  expandedProducts: Set<string>;
  gameVersion: GameVersion;
  getRateSuffix: () => string;
  onHeaderClick: (status: 'deficiency' | 'excess', productId: string, key: string) => void;
  onNodeClick: (
    nodeId: string | undefined,
    status?: 'deficiency' | 'excess',
    productId?: string,
  ) => void;
}

function DiagnosticList({
  items,
  emptyMessage,
  status,
  expandedProducts,
  gameVersion,
  getRateSuffix,
  onHeaderClick,
  onNodeClick,
}: DiagnosticListProps) {
  if (items.length === 0) {
    return <div className={styles['empty-message']}>{emptyMessage}</div>;
  }

  const keyPrefix = status === 'deficiency' ? 'def' : 'exc';
  const rateClass = status === 'deficiency' ? 'deficiency' : 'excess';
  const rateSign = status === 'deficiency' ? '-' : '+';

  return (
    <VirtualList<DiagnosticVirtualItem>
      items={items}
      itemHeight={28}
      height={Math.min(items.length * 28, 140)}
      getKey={(item) => item.key}
    >
      {(item) => {
        if (item.type === 'header') {
          const expandedKey = `${keyPrefix}-${item.gameVersion}-${item.productId}`;
          const isExpanded = expandedProducts.has(expandedKey) || !!item.isExpanded;
          return (
            <div
              className={styles['diagnostic-row-header']}
              role="button"
              tabIndex={0}
              onClick={() => onHeaderClick(status, item.productId, expandedKey)}
              onKeyDown={(event) => {
                if (event.target !== event.currentTarget) return;
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                onHeaderClick(status, item.productId, expandedKey);
              }}
              data-tutorial-diagnostic-status={status}
              data-tutorial-diagnostic-product={item.productId}
            >
              <div className={styles['diagnostic-header-left']}>
                {isExpanded ? <ChevronDown size={10} /> : <ChevronRight size={10} />}
                <span className={styles['diagnostic-product-name']}>
                  {addProductVersionLabel(item.productName, item.gameVersion, gameVersion)}
                </span>
              </div>
              <div className={styles['diagnostic-header-right']}>
                <span className={`${styles['diagnostic-rate']} ${styles[rateClass]}`}>
                  {rateSign}
                  {formatDiagnosticQuantity(item.rate)}
                  {getRateSuffix()}
                </span>
                {item.voidable && (
                  <span className={`${styles['badge']} ${styles['voided']}`}>Voided</span>
                )}
              </div>
            </div>
          );
        }

        return (
          <div
            className={styles['diagnostic-row-node']}
            role="button"
            tabIndex={0}
            onClick={() => onNodeClick(item.nodeId, status, item.productId)}
            onKeyDown={(event) => {
              if (event.target !== event.currentTarget) return;
              if (event.key !== 'Enter' && event.key !== ' ') return;
              event.preventDefault();
              onNodeClick(item.nodeId, status, item.productId);
            }}
            data-tutorial-diagnostic-status={status}
            data-tutorial-diagnostic-product={item.productId}
            data-tutorial-diagnostic-node={item.nodeId}
          >
            <span className={styles['diagnostic-node-indent']}>|- {item.nodeName}</span>
            <div className={styles['diagnostic-node-right']}>
              <span className={`${styles['diagnostic-rate-sub']} ${styles[rateClass]}`}>
                {rateSign}
                {formatDiagnosticQuantity(item.rate)}
                {getRateSuffix()}
              </span>
              {item.voidable && (
                <span className={`${styles['badge']} ${styles['voided']}`}>Voided</span>
              )}
            </div>
          </div>
        );
      }}
    </VirtualList>
  );
}

function getPropagationReason(
  propagation: NonNullable<
    ReturnType<typeof useFlowResultStore.getState>['temperatureDiagnostics']
  >['propagation'],
): string | null {
  if (propagation.converged) return null;
  if (propagation.limitReached) {
    return `temperature propagation reached its ${propagation.iterationLimit}-iteration limit`;
  }
  if (propagation.temperatureInputLimitViolations.length > 0) {
    const details = propagation.temperatureInputLimitViolations
      .map(formatTemperatureInputLimitViolation)
      .join(', ');
    return `temperature inputs exceed configured limits: ${details}`;
  }
  return `temperature propagation did not converge after ${propagation.iterationsRun} iterations`;
}

function getCouplingReason(
  coupling: NonNullable<
    ReturnType<typeof useFlowResultStore.getState>['temperatureDiagnostics']
  >['coupling'],
): string | null {
  if (coupling.converged) return null;
  if (coupling.limitReached) {
    return `temperature coupling reached its ${coupling.passLimit}-pass limit`;
  }
  return `temperature coupling did not settle after ${coupling.passesRun} passes`;
}

function getTemperatureWarning(
  hasCurrentFlowResult: boolean,
  temperatureDiagnostics: ReturnType<
    typeof useFlowResultStore.getState
  >['temperatureDiagnostics'],
): string | null {
  if (!hasCurrentFlowResult || !temperatureDiagnostics) return null;
  if (temperatureDiagnostics.converged) return null;
  const reasons: string[] = [];
  const propagationReason = getPropagationReason(temperatureDiagnostics.propagation);
  if (propagationReason) reasons.push(propagationReason);
  const couplingReason = getCouplingReason(temperatureDiagnostics.coupling);
  if (couplingReason) reasons.push(couplingReason);
  for (const loop of temperatureDiagnostics.propagation.loops) {
    if (!loop.converged && loop.reason !== 'input-temperature-cap-exceeded') {
      reasons.push(formatThermalLoopDiagnostic(loop));
    }
  }
  return reasons.join('; ');
}

function getSignClass(value: number): string {
  if (value > 0.0001) return styles['success'];
  if (value < -0.0001) return styles['error'];
  return styles['neutral'];
}

function getPollutionClass(value: number): string {
  if (value < -0.0001) return styles['success'];
  if (value > 0.0001) return styles['error'];
  return styles['neutral'];
}

function getProfitSuffix(rateMode: string): string {
  if (rateMode === 'minute') return '/m';
  if (rateMode === 'hour') return '/h';
  return '/s';
}

function ProductionStatsPanel() {
  const isStatsMinimized = useUIStore((s) => s.isStatsMinimized);
  const toggleStatsMinimized = useUIStore((s) => s.toggleStatsMinimized);
  const rateMode = useUIStore((s) => s.rateMode);
  const graphVersion = useFlowStore((s) => s.graphVersion);
  const resultGraphVersion = useFlowResultStore((s) => s.graphVersion);
  const resultDataDbVersion = useFlowResultStore((s) => s.dataDbVersion);
  const temperatureDiagnostics = useFlowResultStore((s) => s.temperatureDiagnostics);
  const dataDbVersion = useDataStore((s) => s.dbVersion);
  const hasCurrentFlowResult = areFlowResultVersionsCurrent(
    resultGraphVersion,
    resultDataDbVersion,
    graphVersion,
    dataDbVersion,
  );
  const temperatureWarning = getTemperatureWarning(hasCurrentFlowResult, temperatureDiagnostics);

  useEffect(() => {
    if (!temperatureWarning || !temperatureDiagnostics) return;
    console.error('[Production Stats] Temperature propagation warning:', {
      message: temperatureWarning,
      diagnostics: temperatureDiagnostics,
      graphVersion: resultGraphVersion,
      dataDbVersion: resultDataDbVersion,
    });
  }, [temperatureWarning, temperatureDiagnostics, resultGraphVersion, resultDataDbVersion]);

  const {
    mvUse,
    mvOutput,
    hvUse,
    hvOutput,
    totalModelCount,
    totalMachineCost,
    totalMachineSpace,
    netPollution,
    totalProfit,
    profitMultiplier,
  } = useDashboardStore();

  return (
    <div className={styles['panel']}>
      <button
        className={styles['panel-header']}
        onClick={() => {
          if (isTutorialActive()) return;
          toggleStatsMinimized();
        }}
      >
        <span className={styles['panel-header-title']}>
          <Activity className={styles['panel-header-icon']} size={12} />
          Production Stats
          {temperatureWarning && (
            <span
              className={styles['calculation-warning']}
              aria-label="Temperature propagation warning; see console for details"
            >
              <AlertTriangle size={12} />
            </span>
          )}
        </span>
        {isStatsMinimized ? <ChevronDown size={12} /> : <ChevronUp size={12} />}
      </button>

      {!isStatsMinimized && (
        <div className={styles['panel-body']}>
          <div className={styles['stat-row']}>
            <span className={styles['stat-label']}>
              <Zap size={10} /> MV Power Use
            </span>
            <span className={styles['stat-value']}>{formatPower(mvUse)}</span>
          </div>

          {Math.abs(hvUse) > 0.0001 && (
            <div className={styles['stat-row']}>
              <span className={styles['stat-label']}>
                <Zap size={10} /> HV Power Use
              </span>
              <span className={styles['stat-value']}>{formatPower(hvUse)}</span>
            </div>
          )}

          <div className={styles['stat-row']}>
            <span className={styles['stat-label']}>
              <Zap size={10} className={styles['power-output-icon']} /> MV Power Output
            </span>
            <span className={styles['stat-value']}>{formatPower(mvOutput)}</span>
          </div>

          {Math.abs(hvOutput) > 0.0001 && (
            <div className={styles['stat-row']}>
              <span className={styles['stat-label']}>
                <Zap size={10} className={styles['power-output-icon']} /> HV Power Output
              </span>
              <span className={styles['stat-value']}>{formatPower(hvOutput)}</span>
            </div>
          )}

          <div className={styles['stat-row']}>
            <span className={styles['stat-label']}>
              <AlertTriangle size={10} /> Net Pollution
            </span>
            <span className={`${styles['stat-value']} ${getPollutionClass(netPollution)}`}>
              {formatPollution(netPollution)}
            </span>
          </div>

          <div className={styles['stat-row']}>
            <span className={styles['stat-label']}>
              <TrendingUp size={10} /> Profit
            </span>
            <span className={styles['stat-value']}>
              <span
                className={`${styles['stat-value']} ${styles['profit-pct']} ${getSignClass(profitMultiplier)}`}
              >
                ({profitMultiplier >= 0 ? '+' : ''}
                {profitMultiplier.toFixed(2)}%)
              </span>
              <span className={`${styles['stat-value']} ${getSignClass(totalProfit)}`}>
                {formatCurrency(totalProfit)}
                {getProfitSuffix(rateMode)}
              </span>
            </span>
          </div>

          <div className={styles['stat-row']}>
            <span className={styles['stat-label']}>
              <Coins size={10} /> Machine Cost
            </span>
            <span className={styles['stat-value']}>{formatCurrency(totalMachineCost)}</span>
          </div>

          <div className={styles['stat-row']}>
            <span className={styles['stat-label']}>
              <Ruler size={10} /> Machine Space
            </span>
            <span className={styles['stat-value']}>{formatMachineSpace(totalMachineSpace)}</span>
          </div>

          <div className={styles['stat-row']}>
            <span className={styles['stat-label']}>
              <Boxes size={10} /> Machine Model Count
            </span>
            <span className={styles['stat-value']}>{formatMachineCount(totalModelCount)}</span>
          </div>
        </div>
      )}
    </div>
  );
}

function FlowStatsPanel() {
  const isExtendedMinimized = useUIStore((s) => s.isExtendedMinimized);
  const toggleExtendedMinimized = useUIStore((s) => s.toggleExtendedMinimized);
  const rateMode = useUIStore((s) => s.rateMode);
  const gameVersion = useGlobalSettingsStore((s) => s.settings.gameVersion);
  const { deficienciesMap, excessesMap } = useDashboardStore();
  const [expandedProducts, setExpandedProducts] = useState<Set<string>>(() => new Set());

  const toggleProductExpanded = (key: string) => {
    setExpandedProducts((previous) => toggleSetValue(previous, key));
  };

  const handleNodeClick = (
    nodeId: string | undefined,
    status?: 'deficiency' | 'excess',
    productId?: string,
  ) => {
    if (!nodeId) return;
    if (
      isTutorialActive() &&
      !canPerformTutorialAction({ type: 'dashboard-diagnostic', status, productId, nodeId })
    ) {
      return;
    }

    const nodes = useFlowStore.getState().nodes;
    const node = nodes.find((n) => n.id === nodeId);
    if (!node) return;

    const targetNode =
      isRecipeNode(node) && node.data.groupId
        ? (() => {
            const groupNode = nodes.find((n) => n.id === node.data.groupId);
            return isGroupNode(groupNode) && groupNode.data.collapsed ? groupNode : node;
          })()
        : node;

    if (targetNode) {
      const center = getCanvasNodeCenter(targetNode.id, {
        ...targetNode.position,
        width: targetNode.measured?.width ?? targetNode.width ?? 200,
        height: targetNode.measured?.height ?? targetNode.height ?? 120,
      });
      getCanvasAdapter()?.centerOnGraphPoint(center, 1.2, 250);
      completeTutorialAction({ type: 'dashboard-diagnostic', status, productId, nodeId });
    }
  };

  const handleDiagnosticHeaderClick = (
    status: 'deficiency' | 'excess',
    productId: string,
    key: string,
  ) => {
    if (
      isTutorialActive() &&
      !canPerformTutorialAction({ type: 'dashboard-diagnostic', status, productId })
    ) {
      return;
    }
    toggleProductExpanded(key);
    completeTutorialAction({ type: 'dashboard-diagnostic', status, productId });
  };

  const getRateSuffix = () => {
    if (rateMode === 'minute') return '/m';
    if (rateMode === 'hour') return '/h';
    if (rateMode === 'raw') return ' (raw)';
    return '/s';
  };

  const flatDeficiencies: DiagnosticVirtualItem[] = [];
  deficienciesMap.forEach((group) => {
    const expandedKey = `def-${group.gameVersion}-${group.productId}`;
    const isExpanded = expandedProducts.has(expandedKey);
    flatDeficiencies.push({
      key: `def-header-${group.gameVersion}-${group.productId}`,
      type: 'header',
      productId: group.productId,
      gameVersion: group.gameVersion,
      productName: group.productName,
      rate: group.totalRate,
      isExpanded,
    });
    if (isExpanded) {
      group.nodes.forEach((n) => {
        flatDeficiencies.push({
          key: `def-node-${group.gameVersion}-${group.productId}-${n.nodeId}`,
          type: 'node',
          productId: group.productId,
          gameVersion: group.gameVersion,
          productName: group.productName,
          rate: n.rate,
          nodeId: n.nodeId,
          nodeName: n.nodeName,
        });
      });
    }
  });

  const flatExcesses: DiagnosticVirtualItem[] = [];
  excessesMap.forEach((group) => {
    const expandedKey = `exc-${group.gameVersion}-${group.productId}`;
    const isExpanded = expandedProducts.has(expandedKey);
    flatExcesses.push({
      key: `exc-header-${group.gameVersion}-${group.productId}`,
      type: 'header',
      productId: group.productId,
      gameVersion: group.gameVersion,
      productName: group.productName,
      rate: group.totalRate,
      isExpanded,
      voidable: group.allVoidable,
    });
    if (isExpanded) {
      group.nodes.forEach((n) => {
        flatExcesses.push({
          key: `exc-node-${group.gameVersion}-${group.productId}-${n.nodeId}`,
          type: 'node',
          productId: group.productId,
          gameVersion: group.gameVersion,
          productName: group.productName,
          rate: n.rate,
          nodeId: n.nodeId,
          nodeName: n.nodeName,
          voidable: n.voidable,
        });
      });
    }
  });

  return (
    <div className={styles['panel']}>
      <button
        className={styles['panel-header']}
        onClick={() => {
          if (isTutorialActive()) return;
          toggleExtendedMinimized();
        }}
      >
        <span className={styles['panel-header-title']}>
          <AlertTriangle className={styles['panel-header-icon']} size={12} />
          Flow Stats
        </span>
        {isExtendedMinimized ? <ChevronDown size={12} /> : <ChevronUp size={12} />}
      </button>

      {!isExtendedMinimized && (
        <div className={styles['panel-body']}>
          <div data-tutorial-dashboard="outputs">
            <div className={styles['diagnostic-section-title']}>Deficiencies (Shortages)</div>
            <div className={styles['diagnostic-container']}>
              <DiagnosticList
                items={flatDeficiencies}
                emptyMessage="No shortages detected"
                status="deficiency"
                expandedProducts={expandedProducts}
                gameVersion={gameVersion}
                getRateSuffix={getRateSuffix}
                onHeaderClick={handleDiagnosticHeaderClick}
                onNodeClick={handleNodeClick}
              />
            </div>
          </div>

          <div className={`${styles['diagnostic-section-title']} ${styles['is-spaced']}`}>
            Excess Byproducts
          </div>
          <div className={styles['diagnostic-container']}>
            <DiagnosticList
              items={flatExcesses}
              emptyMessage="No excesses detected"
              status="excess"
              expandedProducts={expandedProducts}
              gameVersion={gameVersion}
              getRateSuffix={getRateSuffix}
              onHeaderClick={handleDiagnosticHeaderClick}
              onNodeClick={handleNodeClick}
            />
          </div>
        </div>
      )}
    </div>
  );
}

function WorldSettingsPanel() {
  const isGlobalSettingsMinimized = useUIStore((s) => s.isGlobalSettingsMinimized);
  const toggleGlobalSettingsMinimized = useUIStore((s) => s.toggleGlobalSettingsMinimized);
  const globalPollution = useGlobalSettingsStore((s) => s.settings.global_pollution);
  const gameVersion = useGlobalSettingsStore((s) => s.settings.gameVersion);
  const currentMonth = useGlobalSettingsStore((s) => s.settings.current_month);
  const difficulty = useGlobalSettingsStore((s) => s.settings.difficulty);
  const oreNodesEnabled = useGlobalSettingsStore((s) => s.settings.oreNodesEnabled);
  const showVariantLimited = useGlobalSettingsStore((s) => s.settings.showVariantLimited);
  const difficultyRules = getDifficultyRulesForVersion(gameVersion, difficulty);
  const effectiveOreNodesEnabled =
    difficultyRules.worldSettings.forced.oreNodesEnabled ?? oreNodesEnabled;
  const forceShowVariantLimited =
    difficultyRules.machineAccess.forceVariantsAndLimited ||
    difficultyRules.machineAccess.allMachinesAvailable;
  const effectiveShowVariantLimited = showVariantLimited || forceShowVariantLimited;
  const setGlobalPollution = useGlobalSettingsStore((s) => s.setGlobalPollution);
  const setCurrentMonth = useGlobalSettingsStore((s) => s.setCurrentMonth);
  const setDifficulty = useGlobalSettingsStore((s) => s.setDifficulty);
  const setOreNodesEnabled = useGlobalSettingsStore((s) => s.setOreNodesEnabled);
  const setShowVariantLimited = useGlobalSettingsStore((s) => s.setShowVariantLimited);
  const setGameVersion = useGlobalSettingsStore((s) => s.setGameVersion);

  const handleGameVersionChange = (targetVersion: GameVersion) => {
    const flowStore = useFlowStore.getState();
    const nextNodes = flowStore.nodes.map((node) => {
      if (!isRecipeNode(node)) return node;
      const sourceVersion = node.data.gameVersion;
      const currentRecipe = resolveActiveRecipe(
        node.data.recipeId,
        node.data.settings,
        node.id,
        undefined,
        { gameVersion: sourceVersion },
      );
      const targetRecipe = resolveActiveRecipe(
        node.data.recipeId,
        node.data.settings,
        node.id,
        undefined,
        { gameVersion: targetVersion },
      );
      const needsManualVersionUpdate =
        !currentRecipe ||
        !targetRecipe ||
        requiresManualRecipeNodeVersionUpdate(node, targetVersion);

      return {
        ...node,
        data: {
          ...node.data,
          gameVersion: needsManualVersionUpdate ? sourceVersion : targetVersion,
          needsVersionMigration: needsManualVersionUpdate,
        },
      };
    });
    const recipeEdges = flowStore.edges.filter((edge) => !edge.id.startsWith('proxy-'));
    const compatibleEdges = recipeEdges.filter((edge) =>
      isAppConnectionValid(edge, {
        nodes: nextNodes,
        edges: recipeEdges,
        excludeEdgeId: edge.id,
      }),
    );
    flowStore.runTransaction(() => {
      setGameVersion(targetVersion);
      flowStore.setNodesAndEdges(nextNodes, compatibleEdges);
    });
    useDashboardStore.getState().recompute();
  };

  return (
    <div className={styles['panel']}>
      <button
        className={styles['panel-header']}
        onClick={() => {
          if (isTutorialActive()) return;
          toggleGlobalSettingsMinimized();
        }}
      >
        <span className={styles['panel-header-title']}>
          <Activity className={styles['panel-header-icon']} size={12} />
          World Settings
        </span>
        {isGlobalSettingsMinimized ? <ChevronDown size={12} /> : <ChevronUp size={12} />}
      </button>

      {!isGlobalSettingsMinimized && (
        <div className={styles['panel-body']}>
          <div className={styles['global-var-group']}>
            <label className={styles['global-var-label']} htmlFor="world-game-version">
              Game Version
            </label>
            <div className={styles['global-var-control']}>
              <select
                id="world-game-version"
                className={styles['global-var-input']}
                value={gameVersion}
                onChange={(event) => handleGameVersionChange(event.target.value as GameVersion)}
              >
                {GAME_VERSIONS.map((version) => (
                  <option key={version.id} value={version.id}>
                    {version.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className={styles['global-var-group']}>
            <label className={styles['global-var-label']} htmlFor="world-difficulty">
              Difficulty
            </label>
            <div className={styles['global-var-control']}>
              <select
                id="world-difficulty"
                className={styles['global-var-input']}
                value={difficulty}
                onChange={(event) => {
                  useFlowStore.getState().runTransaction(() => {
                    setDifficulty(event.target.value as GameDifficulty);
                  });
                  useDashboardStore.getState().recompute();
                }}
              >
                {getDifficultyOptionsForVersion(gameVersion).map(({ value, label }) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className={styles['global-var-group']}>
            <div className={styles['global-var-control']}>
              <label className={styles['global-var-toggle']}>
                <input
                  type="checkbox"
                  checked={effectiveOreNodesEnabled}
                  disabled={difficultyRules.worldSettings.forced.oreNodesEnabled !== undefined}
                  onChange={(event) =>
                    useFlowStore
                      .getState()
                      .runTransaction(() => setOreNodesEnabled(event.target.checked))
                  }
                />
                <span>Ore Nodes</span>
              </label>
            </div>
          </div>

          <div className={styles['global-var-group']}>
            <div className={styles['global-var-control']}>
              <label className={styles['global-var-toggle']}>
                <input
                  type="checkbox"
                  checked={effectiveShowVariantLimited}
                  disabled={forceShowVariantLimited}
                  onChange={(event) =>
                    useFlowStore
                      .getState()
                      .runTransaction(() => setShowVariantLimited(event.target.checked))
                  }
                />
                <span>Variant &amp; Limited Machines</span>
              </label>
            </div>
          </div>

          <div className={styles['global-var-group']}>
            <span className={styles['global-var-label']}>Global Pollution</span>
            <div className={styles['global-var-control']}>
              {(() => {
                const minimumPollution = difficultyRules.worldSettings.minimumGlobalPollution;
                return (
                  <ValidatedNumberInput
                    value={globalPollution}
                    onChange={setGlobalPollution}
                    onFocus={() => useFlowStore.getState().beginTransaction()}
                    onBlur={() => useFlowStore.getState().endTransaction()}
                    defaultValue={1}
                    allowDecimals={true}
                    allowNegatives={minimumPollution === null}
                    min={minimumPollution ?? undefined}
                    step="any"
                    className={styles['global-var-input']}
                  />
                );
              })()}
            </div>
          </div>

          <div className={styles['global-var-group']}>
            <label className={styles['global-var-label']} htmlFor="current-game-month">
              Current Month
            </label>
            <div className={styles['global-var-control']}>
              <select
                id="current-game-month"
                className={styles['global-var-input']}
                value={currentMonth}
                onChange={(event) =>
                  useFlowStore
                    .getState()
                    .runTransaction(() => setCurrentMonth(event.target.value as GameMonth))
                }
              >
                {GAME_MONTHS.map((month) => (
                  <option key={month} value={month}>
                    {month}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function DashboardPanels() {
  useEffect(() => {
    const unsubscribe = initDashboardStore();
    return unsubscribe;
  }, []);

  return (
    <div className={styles['dashboard-container']}>
      <ProductionStatsPanel />
      <FlowStatsPanel />
      <WorldSettingsPanel />
    </div>
  );
}
