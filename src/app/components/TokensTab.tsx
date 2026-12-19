import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Coins,
  Cpu,
  Download,
  FileText,
  FolderTree,
  Gauge,
  Layers,
  Power,
  RefreshCw,
  Settings,
  Wrench,
} from 'lucide-react';
import type {
  ConversationTokenDetail,
  CustomizationCategory,
  ModelPricingRate,
  PluginConfig,
  ProjectSummary,
  TokenMetricsOverview,
} from '../../shared/types';
import { formatTimeAgo } from '../utils';

interface TokensTabProps {
  tokenOverview: TokenMetricsOverview | undefined;
  projects: ProjectSummary[];
  config: PluginConfig;
  busy: boolean;
  onRescan: (workspacePath: string | null) => Promise<void>;
  onChangeWorkspaceScope: (workspacePath: string | null) => Promise<void>;
  onTogglePlugin: (pluginId: string, enabled: boolean, workspacePath: string | null) => Promise<void>;
  onExport: (format: 'csv' | 'json', workspacePath: string | null) => Promise<void>;
  onSyncOnlinePricing: (workspacePath: string | null) => Promise<void>;
  onSavePricingAndBudgets: (patch: {
    tokenRulesBudget: number;
    tokenCustomizationsBudget: number;
    modelPricingRates: ModelPricingRate[];
  }) => Promise<void>;
  onJumpToProject: (projectId: string) => void;
  onJumpToConversation: (projectId: string, conversationId: string) => void;
  onJumpToTree?: (scopeKind: 'conversation', targetId: string) => void;
  onOpenFile?: (filePath: string) => Promise<void>;
}

function formatCompactTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function formatUsd(n: number): string {
  return `$${n.toFixed(2)}`;
}

export const TokensTab: React.FC<TokensTabProps> = ({
  tokenOverview,
  projects,
  config,
  busy,
  onRescan,
  onChangeWorkspaceScope,
  onTogglePlugin,
  onExport,
  onSyncOnlinePricing,
  onSavePricingAndBudgets,
  onJumpToProject,
  onJumpToConversation,
  onJumpToTree,
  onOpenFile,
}) => {
  const realWorkspaces = useMemo(
    () => projects.filter((p) => !p.isVirtual && p.workspacePaths.length > 0),
    [projects],
  );

  const [scopeWs, setScopeWs] = useState<string>(
    tokenOverview?.customizationBudget.workspacePath ?? realWorkspaces[0]?.workspacePaths[0] ?? '',
  );
  const [breakdownCategory, setBreakdownCategory] = useState<CustomizationCategory | 'plugins' | null>(null);
  const [breakdownQuery, setBreakdownQuery] = useState('');
  const [viewGroup, setViewGroup] = useState<'conversations' | 'projects'>('projects');
  const [sortBy, setSortBy] = useState<'tokens' | 'peak' | 'compactions' | 'latency' | 'usd'>('tokens');
  const [convQuery, setConvQuery] = useState('');
  const [selectedConvId, setSelectedConvId] = useState<string>(
    tokenOverview?.conversations[0]?.conversationId ?? '',
  );
  const [showSettings, setShowSettings] = useState(false);
  const [rulesBudgetInput, setRulesBudgetInput] = useState<string>(
    String(config.tokenRulesBudget ?? 20000),
  );
  const [otherBudgetInput, setOtherBudgetInput] = useState<string>(
    String(config.tokenCustomizationsBudget ?? 20000),
  );
  const [ratesDraft, setRatesDraft] = useState<ModelPricingRate[]>(
    () => config.modelPricingRates ?? [],
  );

  useEffect(() => {
    setRatesDraft(config.modelPricingRates ?? []);
    setRulesBudgetInput(String(config.tokenRulesBudget ?? 20000));
    setOtherBudgetInput(String(config.tokenCustomizationsBudget ?? 20000));
  }, [config]);

  const convs = tokenOverview?.conversations ?? [];
  const filteredConvs = useMemo(() => {
    const q = convQuery.trim().toLowerCase();
    const list = q
      ? convs.filter((c) =>
          `${c.title} ${c.projectName} ${c.primaryModel || ''} ${c.conversationId}`
            .toLowerCase()
            .includes(q),
        )
      : [...convs];
    list.sort((a, b) => {
      if (sortBy === 'peak') return b.peakContextTokens - a.peakContextTokens;
      if (sortBy === 'compactions') return b.compactions - a.compactions;
      if (sortBy === 'latency') return b.avgLatencyMs - a.avgLatencyMs;
      if (sortBy === 'usd') return b.estimatedUsd - a.estimatedUsd;
      return b.promptTokens + b.totalGeneratedTokens - (a.promptTokens + a.totalGeneratedTokens);
    });
    return list;
  }, [convs, convQuery, sortBy]);

  const projectRows = useMemo(() => {
    const map = new Map<
      string,
      {
        projectId: string;
        projectName: string;
        chats: ConversationTokenDetail[];
        promptTokens: number;
        outputTokens: number;
        thinkingTokens: number;
        peakContextTokens: number;
        compactions: number;
        latencySum: number;
        llmCalls: number;
        estimatedUsd: number;
        primaryModel: string | null;
      }
    >();
    for (const c of filteredConvs) {
      const cur = map.get(c.projectId) ?? {
        projectId: c.projectId,
        projectName: c.projectName,
        chats: [],
        promptTokens: 0,
        outputTokens: 0,
        thinkingTokens: 0,
        peakContextTokens: 0,
        compactions: 0,
        latencySum: 0,
        llmCalls: 0,
        estimatedUsd: 0,
        primaryModel: c.primaryModel,
      };
      cur.chats.push(c);
      cur.promptTokens += c.promptTokens;
      cur.outputTokens += c.outputTokens;
      cur.thinkingTokens += c.thinkingTokens;
      if (c.peakContextTokens > cur.peakContextTokens) cur.peakContextTokens = c.peakContextTokens;
      cur.compactions += c.compactions;
      cur.latencySum += c.totalLatencyMs;
      cur.llmCalls += c.llmCalls;
      cur.estimatedUsd = Number((cur.estimatedUsd + c.estimatedUsd).toFixed(4));
      if (!cur.primaryModel && c.primaryModel) cur.primaryModel = c.primaryModel;
      map.set(c.projectId, cur);
    }
    const list = Array.from(map.values());
    list.sort((a, b) => {
      if (sortBy === 'peak') return b.peakContextTokens - a.peakContextTokens;
      if (sortBy === 'compactions') return b.compactions - a.compactions;
      if (sortBy === 'latency') {
        const la = a.llmCalls > 0 ? a.latencySum / a.llmCalls : 0;
        const lb = b.llmCalls > 0 ? b.latencySum / b.llmCalls : 0;
        return lb - la;
      }
      if (sortBy === 'usd') return b.estimatedUsd - a.estimatedUsd;
      return (
        b.promptTokens + b.outputTokens + b.thinkingTokens -
        (a.promptTokens + a.outputTokens + a.thinkingTokens)
      );
    });
    return list;
  }, [filteredConvs, sortBy]);

  const activeConv = useMemo(
    () =>
      filteredConvs.find((c) => c.conversationId === selectedConvId) ??
      filteredConvs[0] ??
      null,
    [filteredConvs, selectedConvId],
  );

  const cb = tokenOverview?.customizationBudget;
  const breakdownItems = useMemo(() => {
    if (!cb || !breakdownCategory || breakdownCategory === 'plugins') return [];
    const q = breakdownQuery.trim().toLowerCase();
    return cb.items.filter((i) => {
      if (i.category !== breakdownCategory) return false;
      if (!q) return true;
      return `${i.name} ${i.source} ${i.pluginId || ''} ${i.filePath}`.toLowerCase().includes(q);
    });
  }, [cb, breakdownCategory, breakdownQuery]);

  if (!tokenOverview || !cb) {
    return (
      <div className="card">
        <div className="card-header">
          <span>Tokens &amp; Telemetry Monitor</span>
        </div>
        <div className="stat-label">Token telemetry has not been loaded yet.</div>
        <div className="toolbar" style={{ marginTop: 8 }}>
          <button
            type="button"
            className="btn sm primary"
            disabled={busy}
            onClick={() => void onRescan(scopeWs || null)}
          >
            <RefreshCw size={12} /> Scan Telemetry Now
          </button>
        </div>
      </div>
    );
  }

  const rulesPct = cb.rulesLimit > 0 ? Math.min(100, (cb.rulesTokens / cb.rulesLimit) * 100) : 0;
  const skillsPct = cb.otherLimit > 0 ? Math.min(100, (cb.skillsTokens / cb.otherLimit) * 100) : 0;
  const subPct =
    cb.otherLimit > 0
      ? Math.min(Math.max(0, 100 - skillsPct), (cb.subagentsTokens / cb.otherLimit) * 100)
      : 0;
  const mcpPct =
    cb.otherLimit > 0
      ? Math.min(Math.max(0, 100 - skillsPct - subPct), (cb.mcpTokens / cb.otherLimit) * 100)
      : 0;
  const otherPct = cb.otherLimit > 0 ? (cb.otherTotalTokens / cb.otherLimit) * 100 : 0;

  const totalGen = tokenOverview.totalOutputTokens + tokenOverview.totalThinkingTokens;
  const reasonPct = totalGen > 0 ? Math.round((tokenOverview.totalThinkingTokens / totalGen) * 100) : 0;
  const toolFailPct =
    tokenOverview.totalToolCalls > 0
      ? ((tokenOverview.totalToolErrors / tokenOverview.totalToolCalls) * 100).toFixed(2)
      : '0.00';

  const maxCurvePrompt = Math.max(
    1,
    ...(activeConv?.contextCurve.map((pt) => pt.promptTokens) ?? [1]),
  );

  return (
    <div className="list-stack" style={{ gap: 12 }}>
      {/* Top Toolbar */}
      <div className="card">
        <div className="card-header">
          <div>
            <span>Tokens &amp; Telemetry Monitor</span>
            <div className="stat-label">
              Antigravity Customization Context Budgets + SQLite Trajectory Token Analytics
            </div>
          </div>
          <div className="toolbar">
            <span
              className="badge success tabular"
              title={`Cache hits: ${tokenOverview.cacheHits}, re-parsed: ${tokenOverview.cacheMisses}`}
            >
              Cache: {tokenOverview.cacheHits}/{tokenOverview.cacheHits + tokenOverview.cacheMisses} ({tokenOverview.scanDurationMs}ms)
            </span>
            <select
              className="select"
              value={scopeWs}
              aria-label="Customization workspace scope"
              onChange={(e) => {
                const nextWs = e.target.value;
                setScopeWs(nextWs);
                void onChangeWorkspaceScope(nextWs || null);
              }}
            >
              <option value="">Global Scope Only (~/.gemini + ~/.agents)</option>
              {realWorkspaces.flatMap((p) => {
                if (p.workspacePaths.length <= 1) {
                  return [
                    <option key={p.id} value={p.workspacePaths[0]}>
                      Global + {p.name}
                    </option>,
                  ];
                }
                return p.workspacePaths.map((wp, idx) => {
                  const segs = wp.replace(/[\\/]+$/, '').split(/[\\/]/);
                  const folderName = segs[segs.length - 1] || wp;
                  return (
                    <option key={`${p.id}:${wp}`} value={wp}>
                      Global + {p.name} — {folderName}
                      {idx === 0 ? ' (Primary)' : ''}
                    </option>
                  );
                });
              })}
            </select>
            <button
              type="button"
              className="btn sm"
              disabled={busy}
              onClick={() => void onExport('csv', scopeWs || null)}
            >
              <Download size={12} /> CSV
            </button>
            <button
              type="button"
              className="btn sm"
              disabled={busy}
              onClick={() => void onExport('json', scopeWs || null)}
            >
              <Download size={12} /> JSON
            </button>
            <button
              type="button"
              className="btn sm"
              disabled={busy}
              onClick={() => setShowSettings((v) => !v)}
            >
              <Settings size={12} /> Budgets &amp; Rates
            </button>
            <button
              type="button"
              className="btn sm primary"
              disabled={busy}
              onClick={() => void onRescan(scopeWs || null)}
            >
              <RefreshCw size={12} /> Rescan DBs
            </button>
          </div>
        </div>

        {showSettings && (
          <div
            style={{
              borderTop: '1px solid var(--border-2)',
              paddingTop: 10,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(180px, 1fr))', gap: 10 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                <span>Rules Token Budget (Antigravity default: 20,000)</span>
                <input
                  className="input"
                  type="number"
                  min={1000}
                  step={1000}
                  value={rulesBudgetInput}
                  onChange={(e) => setRulesBudgetInput(e.target.value)}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                <span>Other Customizations Budget (Skills + Subagents + MCP, default: 20,000)</span>
                <input
                  className="input"
                  type="number"
                  min={1000}
                  step={1000}
                  value={otherBudgetInput}
                  onChange={(e) => setOtherBudgetInput(e.target.value)}
                />
              </label>
            </div>
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
                <div style={{ fontSize: 12, fontWeight: 600 }}>
                  Estimated API Pricing Rates ($ USD per 1M tokens)
                  <span className="badge info" style={{ marginLeft: 8 }}>
                    Source: {tokenOverview.pricingSource ?? config.pricingSource ?? 'builtin-verified'}
                    {tokenOverview.pricingSyncedAt
                      ? ` · Synced ${formatTimeAgo(tokenOverview.pricingSyncedAt)}`
                      : ''}
                  </span>
                </div>
                <button
                  type="button"
                  className="btn sm"
                  disabled={busy}
                  title="Fetch latest model pricing from BerriAI/litellm GitHub registry"
                  onClick={() => void onSyncOnlinePricing(scopeWs || null)}
                >
                  <RefreshCw size={11} /> Sync Live Rates Online
                </button>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 8 }}>
                {ratesDraft.map((r, idx) => (
                  <div key={r.pattern + idx} className="list-row" style={{ padding: 8, flexDirection: 'column', alignItems: 'stretch', gap: 6 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <strong className="mono">Pattern: {r.pattern}</strong>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6, fontSize: 11 }}>
                      <label>
                        In $/1M
                        <input
                          className="input"
                          type="number"
                          step="0.05"
                          value={r.inputPerMillionUsd}
                          onChange={(e) => {
                            const val = Number(e.target.value) || 0;
                            setRatesDraft((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, inputPerMillionUsd: val } : x)),
                            );
                          }}
                        />
                      </label>
                      <label>
                        Out $/1M
                        <input
                          className="input"
                          type="number"
                          step="0.05"
                          value={r.outputPerMillionUsd}
                          onChange={(e) => {
                            const val = Number(e.target.value) || 0;
                            setRatesDraft((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, outputPerMillionUsd: val } : x)),
                            );
                          }}
                        />
                      </label>
                      <label>
                        Think $/1M
                        <input
                          className="input"
                          type="number"
                          step="0.05"
                          value={r.thinkingPerMillionUsd ?? r.outputPerMillionUsd}
                          onChange={(e) => {
                            const val = Number(e.target.value) || 0;
                            setRatesDraft((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, thinkingPerMillionUsd: val } : x)),
                            );
                          }}
                        />
                      </label>
                    </div>
                  </div>
                ))}
              </div>
            </div>
            <div className="toolbar">
              <button
                type="button"
                className="btn sm primary"
                disabled={busy}
                onClick={() =>
                  void onSavePricingAndBudgets({
                    tokenRulesBudget: Math.max(1000, Number(rulesBudgetInput) || 20000),
                    tokenCustomizationsBudget: Math.max(1000, Number(otherBudgetInput) || 20000),
                    modelPricingRates: ratesDraft,
                  })
                }
              >
                Save Budgets &amp; Rates
              </button>
              <button type="button" className="btn sm" onClick={() => setShowSettings(false)}>
                Close
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Section 1: Antigravity Customization Context Budget */}
      <div className="card">
        <div className="card-header">
          <div>
            <span>Customization Token Budget (Prompt Overhead Before Conversation Starts)</span>
            <div className="stat-label">
              If a budget is exceeded, large rules risk demotion to path pointers and oversized customizations may be excluded.
            </div>
          </div>
          <div className="toolbar">
            <span className="badge info tabular">
              {(cb.rulesTokens + cb.otherTotalTokens).toLocaleString()} / {(cb.rulesLimit + cb.otherLimit).toLocaleString()} combined
            </span>
            <button
              type="button"
              className={`btn sm ${breakdownCategory === 'plugins' ? 'primary' : ''}`}
              onClick={() =>
                setBreakdownCategory((prev) => (prev === 'plugins' ? null : 'plugins'))
              }
            >
              <Power size={12} /> Manage Plugins ({cb.plugins.length})
            </button>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 14 }}>
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 5 }}>
              <strong>Rules</strong>
              <span className="mono tabular">
                {cb.rulesTokens.toLocaleString()} / {cb.rulesLimit.toLocaleString()} tokens ({rulesPct.toFixed(1)}%)
              </span>
            </div>
            <div className="progress-track" style={{ height: 10 }}>
              <div
                className="progress-fill"
                style={{
                  width: `${Math.max(cb.rulesTokens > 0 ? 1.5 : 0, rulesPct)}%`,
                  background: cb.rulesTokens > cb.rulesLimit ? '#ef4444' : '#3b82f6',
                }}
              />
            </div>
          </div>

          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 5 }}>
              <strong>Other Customizations</strong>
              <span className="mono tabular">
                {cb.otherTotalTokens.toLocaleString()} / {cb.otherLimit.toLocaleString()} tokens ({otherPct.toFixed(1)}%)
              </span>
            </div>
            <div className="progress-track" style={{ height: 10, display: 'flex', overflow: 'hidden' }}>
              <div
                style={{ width: `${skillsPct}%`, background: '#22c55e', height: '100%' }}
                title={`Skills: ${cb.skillsTokens.toLocaleString()} tokens`}
              />
              <div
                style={{ width: `${subPct}%`, background: '#a855f7', height: '100%' }}
                title={`Subagents: ${cb.subagentsTokens.toLocaleString()} tokens`}
              />
              <div
                style={{ width: `${mcpPct}%`, background: '#eab308', height: '100%' }}
                title={`MCP Tools: ${cb.mcpTokens.toLocaleString()} tokens`}
              />
            </div>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: 8 }}>
          {(
            [
              {
                cat: 'rules' as const,
                label: 'Rules',
                color: '#3b82f6',
                tokens: cb.rulesTokens,
                pct: cb.rulesLimit > 0 ? (cb.rulesTokens / cb.rulesLimit) * 100 : 0,
                count: cb.items.filter((i) => i.category === 'rules' && i.enabled).length,
              },
              {
                cat: 'skills' as const,
                label: 'Skills',
                color: '#22c55e',
                tokens: cb.skillsTokens,
                pct: cb.otherLimit > 0 ? (cb.skillsTokens / cb.otherLimit) * 100 : 0,
                count: cb.items.filter(
                  (i) => i.category === 'skills' && i.source !== 'builtin' && i.enabled,
                ).length,
              },
              {
                cat: 'subagents' as const,
                label: 'Subagents',
                color: '#a855f7',
                tokens: cb.subagentsTokens,
                pct: cb.otherLimit > 0 ? (cb.subagentsTokens / cb.otherLimit) * 100 : 0,
                count: cb.items.filter((i) => i.category === 'subagents' && i.enabled).length,
              },
              {
                cat: 'mcp' as const,
                label: 'MCP Tools',
                color: '#eab308',
                tokens: cb.mcpTokens,
                pct: cb.otherLimit > 0 ? (cb.mcpTokens / cb.otherLimit) * 100 : 0,
                count: cb.items.filter((i) => i.category === 'mcp' && i.enabled).length,
              },
            ] as const
          ).map((b) => {
            const isSel = breakdownCategory === b.cat;
            return (
              <button
                key={b.cat}
                type="button"
                className={`list-row ${isSel ? 'selected' : ''}`}
                style={{ cursor: 'pointer', flexDirection: 'column', alignItems: 'flex-start', gap: 2, color: 'inherit' }}
                onClick={() => setBreakdownCategory((prev) => (prev === b.cat ? null : b.cat))}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, width: '100%' }}>
                  <span
                    style={{
                      width: 9,
                      height: 9,
                      borderRadius: '50%',
                      background: b.color,
                      display: 'inline-block',
                      flexShrink: 0,
                    }}
                  />
                  <strong>{b.label}</strong>
                  <span className="stat-label mono tabular" style={{ marginLeft: 'auto' }}>
                    {b.tokens.toLocaleString()} tok ({b.pct.toFixed(1)}%)
                  </span>
                </div>
                <div className="stat-label" style={{ color: '#60a5fa' }}>
                  {isSel ? 'Hide' : 'Show'} {b.count} breakdown{b.count === 1 ? '' : 's'}
                </div>
              </button>
            );
          })}
        </div>

        {cb.warnings.length > 0 && (
          <div className="banner warning">
            <AlertTriangle size={14} />
            <span>{cb.warnings.join(' · ')}</span>
          </div>
        )}

        {/* Expandable Category or Plugin Breakdown Drawer */}
        {breakdownCategory === 'plugins' && (
          <div style={{ borderTop: '1px solid var(--border-2)', paddingTop: 10 }}>
            <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>
              Installed Plugins by Customization Token Footprint (toggle saves ~/.gemini/config/config.json with backup)
            </div>
            <div className="list-stack" style={{ maxHeight: 240, overflowY: 'auto' }}>
              {cb.plugins.map((pl) => (
                <div key={pl.pluginId} className="list-row">
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <strong>{pl.pluginId}</strong>
                      <span className={`badge ${pl.enabled ? 'success' : ''}`}>
                        {pl.enabled ? 'Enabled' : 'Disabled'}
                      </span>
                      {pl.version && <span className="badge mono">v{pl.version}</span>}
                    </div>
                    <div className="stat-label mono">
                      {pl.itemCount} item(s) &middot; Rules: {pl.ruleTokens} tok &middot; Skills: {pl.skillTokens} tok &middot; MCP: {pl.mcpTokens} tok
                    </div>
                  </div>
                  <div className="toolbar">
                    <span className="badge info tabular">{pl.totalTokens.toLocaleString()} tok</span>
                    <button
                      type="button"
                      className={`btn sm ${pl.enabled ? 'danger' : 'primary'}`}
                      disabled={busy}
                      onClick={() => void onTogglePlugin(pl.pluginId, !pl.enabled, scopeWs || null)}
                    >
                      <Power size={11} /> {pl.enabled ? 'Disable' : 'Enable'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {breakdownCategory && breakdownCategory !== 'plugins' && (
          <div style={{ borderTop: '1px solid var(--border-2)', paddingTop: 10 }}>
            <div className="toolbar" style={{ marginBottom: 8 }}>
              <strong style={{ fontSize: 12, textTransform: 'uppercase' }}>
                {breakdownCategory} Breakdown ({breakdownItems.length})
              </strong>
              <input
                className="input"
                style={{ maxWidth: 260 }}
                placeholder={`Filter ${breakdownCategory}...`}
                value={breakdownQuery}
                onChange={(e) => setBreakdownQuery(e.target.value)}
              />
              {breakdownCategory === 'skills' && (
                <span className="stat-label">
                  Note: Built-in Antigravity skills are shown for reference and excluded from user custom budget %.
                </span>
              )}
            </div>
            <div className="list-stack" style={{ maxHeight: 240, overflowY: 'auto' }}>
              {breakdownItems.slice(0, 80).map((item) => (
                <div key={item.id} className="list-row">
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <strong>{item.name}</strong>
                      <span className="badge">{item.source}</span>
                      {item.pluginId && <span className="badge info">{item.pluginId}</span>}
                      {item.truncatedRisk && <span className="badge warning">Demotion Risk (&gt;3K)</span>}
                    </div>
                    <div className="stat-label mono truncate" title={item.filePath}>
                      {item.filePath}
                    </div>
                  </div>
                  <div className="toolbar">
                    <span className="badge tabular">{item.estimatedTokens.toLocaleString()} tok</span>
                    {onOpenFile && item.filePath && (
                      <button
                        type="button"
                        className="btn sm"
                        onClick={() => void onOpenFile(item.filePath)}
                      >
                        <FileText size={11} /> Open
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Section 2: 4 Telemetry KPIs */}
      <div className="grid-cards">
        <div className="card">
          <div className="card-header">
            <span>Total Prompt Context</span>
            <Layers size={15} />
          </div>
          <div className="stat-value tabular">{formatCompactTokens(tokenOverview.totalPromptTokens)}</div>
          <div className="stat-label tabular">
            {tokenOverview.totalLlmCalls.toLocaleString()} LLM turns &middot;{' '}
            {tokenOverview.totalLlmCalls > 0
              ? formatCompactTokens(Math.round(tokenOverview.totalPromptTokens / tokenOverview.totalLlmCalls))
              : '0'}{' '}
            avg ctx/turn
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <span>Generated (Out + Think)</span>
            <Cpu size={15} />
          </div>
          <div className="stat-value tabular">{formatCompactTokens(totalGen)}</div>
          <div className="stat-label tabular">
            Out: {formatCompactTokens(tokenOverview.totalOutputTokens)} &middot; Think:{' '}
            {formatCompactTokens(tokenOverview.totalThinkingTokens)} ({reasonPct}% reason)
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <span>Peak Context &amp; Compactions</span>
            <Gauge size={15} />
          </div>
          <div className="stat-value tabular">{formatCompactTokens(tokenOverview.peakContextTokens)} max</div>
          <div className="stat-label tabular">
            {tokenOverview.totalCompactions} compaction drop(s) &middot; {tokenOverview.avgLatencyMs}ms avg LLM call
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <span>Est. API Value &amp; Tool Ops</span>
            <Coins size={15} />
          </div>
          <div className="stat-value tabular">{formatUsd(tokenOverview.totalEstimatedUsd)}</div>
          <div className="stat-label tabular">
            {tokenOverview.totalToolCalls.toLocaleString()} tool calls ({tokenOverview.totalToolErrors} errs, {toolFailPct}%)
          </div>
        </div>
      </div>

      {/* Section 3: Projects / Conversations Master-Detail */}
      <div className="split-2">
        <div className="card">
          <div className="card-header">
            <span>Token Usage by {viewGroup === 'projects' ? 'Project' : 'Conversation'}</span>
            <div className="toolbar">
              <button
                type="button"
                className={`btn sm ${viewGroup === 'projects' ? 'primary' : ''}`}
                onClick={() => setViewGroup('projects')}
              >
                By Project ({projectRows.length})
              </button>
              <button
                type="button"
                className={`btn sm ${viewGroup === 'conversations' ? 'primary' : ''}`}
                onClick={() => setViewGroup('conversations')}
              >
                All Chats ({filteredConvs.length})
              </button>
            </div>
          </div>

          <div className="toolbar">
            <input
              className="input"
              style={{ flex: 1, minWidth: 160 }}
              placeholder="Filter projects, chats, or models..."
              value={convQuery}
              onChange={(e) => setConvQuery(e.target.value)}
            />
            <select
              className="select"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
            >
              <option value="tokens">Sort: Total Tokens</option>
              <option value="peak">Sort: Peak Context</option>
              <option value="compactions">Sort: Compactions</option>
              <option value="latency">Sort: Avg Latency</option>
              <option value="usd">Sort: Est. USD</option>
            </select>
          </div>

          <div className="list-stack" style={{ maxHeight: 460, overflowY: 'auto' }}>
            {viewGroup === 'projects'
              ? projectRows.map((pr) => (
                  <div key={pr.projectId} className="list-stack" style={{ gap: 4 }}>
                    <div
                      className="list-row"
                      style={{ background: 'rgba(59,130,246,0.08)', cursor: 'pointer' }}
                      onClick={() => {
                        if (pr.chats[0]) setSelectedConvId(pr.chats[0].conversationId);
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <strong>{pr.projectName}</strong>
                          <span className="badge">{pr.chats.length} chat(s)</span>
                          {pr.primaryModel && <span className="badge info mono">{pr.primaryModel}</span>}
                          {pr.compactions > 0 && (
                            <span className="badge warning">{pr.compactions}x compact</span>
                          )}
                        </div>
                        <div className="stat-label tabular mono">
                          Prompt {formatCompactTokens(pr.promptTokens)} &middot; Out {formatCompactTokens(pr.outputTokens)} &middot; Think {formatCompactTokens(pr.thinkingTokens)} &middot; Peak {formatCompactTokens(pr.peakContextTokens)}
                        </div>
                      </div>
                      <div className="toolbar">
                        <span className="badge success tabular">{formatUsd(pr.estimatedUsd)}</span>
                        <button
                          type="button"
                          className="btn sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            onJumpToProject(pr.projectId);
                          }}
                        >
                          <ArrowRight size={11} />
                        </button>
                      </div>
                    </div>
                    {pr.chats.slice(0, 6).map((c) => {
                      const sel = activeConv?.conversationId === c.conversationId;
                      return (
                        <button
                          key={c.conversationId}
                          type="button"
                          className={`list-row ${sel ? 'selected' : ''}`}
                          style={{
                            marginLeft: 14,
                            width: 'calc(100% - 14px)',
                            textAlign: 'left',
                            cursor: 'pointer',
                            color: 'inherit',
                          }}
                          onClick={() => setSelectedConvId(c.conversationId)}
                        >
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div className="truncate" style={{ fontWeight: 600 }}>
                              {c.title}
                            </div>
                            <div className="stat-label tabular mono">
                              {formatCompactTokens(c.promptTokens)} prompt &middot; {formatCompactTokens(c.totalGeneratedTokens)} gen &middot; peak {formatCompactTokens(c.peakContextTokens)} &middot; {c.llmCalls} turns
                            </div>
                          </div>
                          <span className="badge tabular">{formatUsd(c.estimatedUsd)}</span>
                        </button>
                      );
                    })}
                  </div>
                ))
              : filteredConvs.map((c) => {
                  const sel = activeConv?.conversationId === c.conversationId;
                  return (
                    <button
                      key={c.conversationId}
                      type="button"
                      className={`list-row ${sel ? 'selected' : ''}`}
                      style={{ textAlign: 'left', cursor: 'pointer', color: 'inherit' }}
                      onClick={() => setSelectedConvId(c.conversationId)}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <strong className="truncate">{c.title}</strong>
                          <span className="badge info">{c.projectName}</span>
                          {c.compactions > 0 && (
                            <span className="badge warning">{c.compactions}x</span>
                          )}
                        </div>
                        <div className="stat-label tabular mono">
                          {c.primaryModel || 'unknown'} &middot; Prompt {formatCompactTokens(c.promptTokens)} &middot; Peak {formatCompactTokens(c.peakContextTokens)} &middot; {c.avgLatencyMs}ms/turn
                        </div>
                      </div>
                      <span className="badge tabular">{formatUsd(c.estimatedUsd)}</span>
                    </button>
                  );
                })}
          </div>
        </div>

        {/* Right Detail Inspector: Context Curve, Model Mix, Tool Telemetry */}
        <div className="list-stack" style={{ gap: 12 }}>
          <div className="card">
            <div className="card-header">
              <div style={{ minWidth: 0, flex: 1 }}>
                <span className="truncate">
                  {activeConv ? activeConv.title : 'Select a Conversation'}
                </span>
                {activeConv && (
                  <div className="stat-label mono truncate">
                    {activeConv.projectName} &middot; {activeConv.conversationId}
                    {activeConv.updatedAt ? ` · ${formatTimeAgo(activeConv.updatedAt)}` : ''}
                  </div>
                )}
              </div>
              {activeConv && (
                <div className="toolbar">
                  {onJumpToTree && (
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => onJumpToTree('conversation', activeConv.conversationId)}
                    >
                      <FolderTree size={11} /> Tree
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn sm primary"
                    onClick={() =>
                      onJumpToConversation(activeConv.projectId, activeConv.conversationId)
                    }
                  >
                    <ArrowRight size={11} /> Inspect Chat
                  </button>
                </div>
              )}
            </div>

            {activeConv ? (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                  <span>Prompt Context Curve Across Turns</span>
                  <span className="stat-label tabular">
                    Peak {activeConv.peakContextTokens.toLocaleString()} &middot; Latest{' '}
                    {activeConv.latestContextTokens.toLocaleString()} &middot;{' '}
                    <span style={{ color: '#f59e0b' }}>{activeConv.compactions} compaction(s)</span>
                  </span>
                </div>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'flex-end',
                    gap: 3,
                    height: 82,
                    padding: 6,
                    background: 'rgba(0,0,0,0.3)',
                    border: '1px solid var(--border-2)',
                    borderRadius: 4,
                  }}
                >
                  {activeConv.contextCurve.map((pt, idx) => {
                    const pct = Math.max(6, Math.round((pt.promptTokens / maxCurvePrompt) * 100));
                    return (
                      <div
                        key={`${pt.stepIndex}-${idx}`}
                        title={`Step #${pt.stepIndex}: ${pt.promptTokens.toLocaleString()} prompt tokens${pt.compacted ? ' (Compacted)' : ''}`}
                        style={{
                          flex: 1,
                          minWidth: 4,
                          height: `${pct}%`,
                          borderRadius: '2px 2px 0 0',
                          background: pt.compacted ? '#f59e0b' : '#38bdf8',
                        }}
                      />
                    );
                  })}
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, fontSize: 12 }}>
                  <div className="list-row" style={{ flexDirection: 'column', alignItems: 'flex-start' }}>
                    <span className="stat-label">Prompt / Out / Think</span>
                    <strong className="mono tabular">
                      {formatCompactTokens(activeConv.promptTokens)} / {formatCompactTokens(activeConv.outputTokens)} / {formatCompactTokens(activeConv.thinkingTokens)}
                    </strong>
                  </div>
                  <div className="list-row" style={{ flexDirection: 'column', alignItems: 'flex-start' }}>
                    <span className="stat-label">Avg Latency / Calls</span>
                    <strong className="mono tabular">
                      {activeConv.avgLatencyMs}ms &middot; {activeConv.llmCalls} turns
                    </strong>
                  </div>
                  <div className="list-row" style={{ flexDirection: 'column', alignItems: 'flex-start' }}>
                    <span className="stat-label">Tools / Errors / Est.</span>
                    <strong className="mono tabular">
                      {activeConv.toolCalls} ({activeConv.toolErrors} err) &middot; {formatUsd(activeConv.estimatedUsd)}
                    </strong>
                  </div>
                </div>
              </>
            ) : (
              <div className="stat-label">No trajectory telemetry available for filter.</div>
            )}
          </div>

          <div className="split-2 split-equal">
            <div className="card">
              <div className="card-header">
                <span>Model Breakdown</span>
                <Activity size={14} />
              </div>
              <div className="list-stack" style={{ maxHeight: 210, overflowY: 'auto' }}>
                {tokenOverview.byModel.map((m) => (
                  <div key={m.model} className="list-row">
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className="mono truncate" style={{ fontWeight: 600 }}>
                        {m.model}
                      </div>
                      <div className="stat-label tabular">
                        {m.llmCalls} calls &middot; Prompt {formatCompactTokens(m.promptTokens)} &middot; Gen {formatCompactTokens(m.outputTokens + m.thinkingTokens)}
                      </div>
                    </div>
                    <span className="badge success tabular">{formatUsd(m.estimatedUsd)}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="card">
              <div className="card-header">
                <span>Top Tools &amp; Error Rates</span>
                <Wrench size={14} />
              </div>
              <div className="list-stack" style={{ maxHeight: 210, overflowY: 'auto' }}>
                {tokenOverview.topTools.map((t) => (
                  <div key={t.name} className="list-row">
                    <span className="mono truncate" style={{ flex: 1 }} title={t.name}>
                      {t.name}
                    </span>
                    <span className="badge tabular">{t.calls}</span>
                    {t.errors > 0 && <span className="badge danger tabular">{t.errors} err</span>}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
