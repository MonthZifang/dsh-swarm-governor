window.__ModuleLoader__.load({
  id: 'dsh-swarm-governor',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const NS = 'swarm-governor';
    const SECTION_ID = 'swarm-governor';
    const BUNDLE_KEY = 'dsh-swarm-governor';
    const STATUS_MS = 5000;

    const zh = {
      section: '蜂群调度',
      subtitle: '有活动目标时，自动把子智能体补到设定人数，并在每个智能体结束后从任务板续派下一个。',
      loading: '读取中…',
      error: '读取失败',
      retry: '重试',
      retrying: '重试中…',
      noSession: '打开一个会话后这里会显示该会话的蜂群状态。',
      notLive: '该会话当前不在运行。',
      notLead: '当前会话不是团队 Lead（子智能体会话不参与调度）。',
      detached: '调度器还没接管该会话：会话缺少 subagents 服务，或插件刚重载。',
      disabled: '本会话调度已关闭：打开上方的「本会话启用调度」即可恢复。',
      roster: '人数',
      warming: '同步中…',
      running: '运行',
      idle: '空闲',
      provisioning: '启动中',
      underFloor: '低于下限',
      board: '任务板',
      ready: '待派',
      inProgress: '进行中',
      completed: '已完成',
      noGoal: '没有活动目标',
      goalPhase: '目标',
      goalRounds: '轮次 {n}/{max}',
      disarmed: '目标已挂起（不自动续跑）',
      roundsUnlimited: '不限',
      teamOff: '团队模式未开启',
      teamOn: '团队模式已开启',
      blockedReason: '阻塞原因：{msg}',
      on: '开',
      off: '关',
      toggleEnable: '新会话默认启用',
      sessionToggle: '本会话启用调度',
      sessionToggleHint: '仅作用于当前会话',
      toggleSpawn: '自动补充',
      dispatch: '派发空闲成员',
      numbers: '人数',
      target: '目标',
      floor: '下限',
      ceiling: '上限',
      save: '保存',
      saving: '保存中…',
      saved: '已保存',
      saveFailed: '保存失败：{msg}',
      advanced: '高级设置（执行模式、质量门等）',
      goalTitle: '建立一个目标：建立后自动连续运行，直到完成或轮次用尽',
      objectiveLabel: '目标描述',
      objectivePlaceholder: '例如：把 Quelmara 三端与统一核心收口到可验收状态',
      roundsLabel: '轮次上限',
      roundsHint: '轮次 = Lead 自动继续的回合上限；留空使用 profile 默认上限（256 轮）。',
      createGoal: '建立目标',
      creating: '创建中…',
      pause: '暂停',
      resume: '恢复',
      complete: '完成目标',
      confirmComplete: '确认完成？',
      clear: '清除目标',
      confirmClear: '确认清除？',
      cancel: '取消',
      goalCreated: '目标已建立，调度器开始工作',
      goalActionOk: '操作已提交',
      goalFailed: '目标操作失败：{msg}',
      mode: '执行模式',
      modeEnforce: '强制',
      modeAdvise: '仅提醒',
      modeDry: '演练',
      quality: '任务质量门',
      qStrict: '严格',
      qWarn: '警告',
      qOff: '关闭',
      autoTeam: '目标出现时自动开团队',
      releaseStale: '清理僵尸任务（属主已结束）',
      forceHeadcount: '强制补满人数（不等任务）',
      onlyGoal: '仅在目标期间调度',
      pageHint: '这些是 Host 端共享参数；每个会话的启停请在右侧会话面板里单独切换。保存后插件按新配置重载。',
      errGoalExists: '已有未完成的目标，请先完成或清除它',
      errGoalInvalid: '目标当前状态不允许这个操作',
      errSession: '会话不在运行',
      errNotLead: '该会话不是团队 Lead',
      errConfig: '当前 profile 无法保存配置',
    };

    const en = {
      section: 'Swarm governor',
      subtitle: 'While a goal is active, keeps the subagent swarm at the configured size and refills it from the task board as each teammate settles.',
      loading: 'Loading…',
      error: 'Read failed',
      retry: 'Retry',
      retrying: 'Retrying…',
      noSession: 'Open a Session to see its swarm status here.',
      notLive: 'That Session is not running.',
      notLead: 'This Session is not a Team Lead (subagent sessions are not governed).',
      detached: 'The governor has not attached to this Session yet (missing subagents service, or the plugin just reloaded).',
      disabled: 'This Session is off. Turn “Enable for this Session” back on above.',
      roster: 'Swarm',
      warming: 'syncing…',
      running: 'running',
      idle: 'idle',
      provisioning: 'starting',
      underFloor: 'below floor',
      board: 'Board',
      ready: 'ready',
      inProgress: 'in progress',
      completed: 'completed',
      noGoal: 'No active goal',
      goalPhase: 'Goal',
      goalRounds: 'round {n}/{max}',
      disarmed: 'goal disarmed (not continuing)',
      roundsUnlimited: 'no cap',
      teamOff: 'Team mode is off',
      teamOn: 'Team mode is on',
      blockedReason: 'Blocked: {msg}',
      on: 'On',
      off: 'Off',
      toggleEnable: 'Default on for new Sessions',
      sessionToggle: 'Enable for this Session',
      sessionToggleHint: 'applies to this Session only',
      toggleSpawn: 'Auto top-up',
      dispatch: 'Dispatch idle members',
      numbers: 'Headcount',
      target: 'Target',
      floor: 'Floor',
      ceiling: 'Ceiling',
      save: 'Save',
      saving: 'Saving…',
      saved: 'Saved',
      saveFailed: 'Save failed: {msg}',
      advanced: 'Advanced (mode, quality gate, …)',
      goalTitle: 'Start a goal: it runs continuously until complete or the round budget is spent',
      objectiveLabel: 'Objective',
      objectivePlaceholder: 'e.g. close out the Quelmara three-surface and unified-core work to an acceptable state',
      roundsLabel: 'Round cap',
      roundsHint: 'Rounds = how many turns the Lead may continue automatically; empty uses the profile default cap (256).',
      createGoal: 'Start goal',
      creating: 'Creating…',
      pause: 'Pause',
      resume: 'Resume',
      complete: 'Complete goal',
      confirmComplete: 'Confirm complete?',
      clear: 'Clear goal',
      confirmClear: 'Confirm clear?',
      cancel: 'Cancel',
      goalCreated: 'Goal created; the governor is now working',
      goalActionOk: 'Done',
      goalFailed: 'Goal action failed: {msg}',
      mode: 'Mode',
      modeEnforce: 'Enforce',
      modeAdvise: 'Advise',
      modeDry: 'Dry run',
      quality: 'Task quality gate',
      qStrict: 'Strict',
      qWarn: 'Warn',
      qOff: 'Off',
      autoTeam: 'Enable Team mode when a goal appears',
      releaseStale: 'Release tasks whose owner is gone',
      forceHeadcount: 'Force full headcount (ignore the board)',
      onlyGoal: 'Govern only while a goal is active',
      pageHint: 'These are shared Host-side parameters. Enable or disable each Session separately in its right-hand panel. Saving reloads the plugin.',
      errGoalExists: 'A goal is already unfinished; complete or clear it first',
      errGoalInvalid: 'The goal does not allow this action in its current phase',
      errSession: 'That Session is not running',
      errNotLead: 'That Session is not a Team Lead',
      errConfig: 'This profile cannot persist configuration',
    };

    function tFactory(dict) {
      return (key, params) => {
        const template = dict[key] !== undefined ? dict[key] : key;
        if (!params) return template;
        return String(template).replace(/\{(\w+)\}/g, (_, name) => (params[name] === undefined ? '' : String(params[name])));
      };
    }

    // --- shared inline styles, theme tokens only -----------------------------
    const text = { color: 'var(--dsw-alias-label-primary)', fontSize: 13, lineHeight: 1.55 };
    const dim = { color: 'var(--dsw-alias-label-secondary)', fontSize: 13, lineHeight: 1.55 };
    const row = { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' };
    const input = {
      background: 'var(--dsw-alias-bg-base)',
      border: '1px solid var(--dsw-alias-border-l1)',
      borderRadius: 6,
      color: 'var(--dsw-alias-label-primary)',
      padding: '3px 6px',
      width: 58,
      fontSize: 13,
      fontFamily: 'inherit',
    };
    const button = {
      background: 'var(--dsw-alias-bg-layer-2)',
      border: '1px solid var(--dsw-alias-border-l1)',
      borderRadius: 7,
      color: 'var(--dsw-alias-label-primary)',
      padding: '4px 10px',
      fontSize: 13,
      fontFamily: 'inherit',
      cursor: 'pointer',
    };
    const primaryButton = { ...button, background: 'var(--dsw-alias-brand-primary)', borderColor: 'transparent', color: 'var(--dsw-alias-bg-base)' };
    const chip = {
      border: '1px solid var(--dsw-alias-border-l1)',
      borderRadius: 999,
      padding: '1px 7px',
      fontSize: 12,
      color: 'var(--dsw-alias-label-secondary)',
      whiteSpace: 'nowrap',
    };
    const noticeStyle = (kind) => ({
      fontSize: 13,
      color: kind === 'error' ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-state-success-primary)',
    });

    // --- transport -----------------------------------------------------------

    async function readJson(response) {
      let body = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      if (!response.ok || !body || body.ok !== true) {
        const reason = body && body.error ? body.error : 'http-' + response.status;
        const failure = new Error(reason);
        failure.code = body && body.code ? body.code : reason;
        throw failure;
      }
      return body;
    }

    // The Host matches exact paths ("/api/swarm-governor/..."), so the relative
    // spelling is resolved against the page origin: a relative base URL would
    // produce "api/..." and the Host would answer 404.
    const API = '/api/swarm-governor/';

    function postJson(path, body) {
      return fetch(API + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }).then(readJson);
    }

    function loadStatus(sessionId) {
      const query = sessionId ? '?session=' + encodeURIComponent(String(sessionId)) : '';
      return fetch(API + 'status' + query, { headers: { accept: 'application/json' } }).then(readJson);
    }

    function saveConfig(patch) {
      return postJson('config', { patch });
    }

    function sendGoal(body) {
      return postJson('goal', body);
    }

    function saveSessionEnabled(sessionId, enabled) {
      return postJson('session', { session: sessionId, enabled });
    }

    function failureText(t, error) {
      const code = error && error.code ? String(error.code) : '';
      if (code === 'GOAL_ALREADY_EXISTS') return t('errGoalExists');
      if (code === 'GOAL_INVALID_TRANSITION') return t('errGoalInvalid');
      if (code === 'session-not-live' || code === 'session-not-live'.toUpperCase()) return t('errSession');
      if (code === 'not-a-lead') return t('errNotLead');
      if (code === 'config-unavailable') return t('errConfig');
      return String((error && error.message) || error);
    }

    function useStatus(sessionId) {
      const [state, setState] = React.useState({ loading: true, retrying: false, data: null, error: null });
      const alive = React.useRef(true);
      const inflight = React.useRef(false);
      const queued = React.useRef(false);
      const load = React.useCallback(() => {
        if (inflight.current) {
          queued.current = true;
          return;
        }
        inflight.current = true;
        setState((prev) => (prev.error || prev.loading ? { ...prev, loading: true, retrying: true } : prev));
        loadStatus(sessionId)
          .then((data) => {
            if (alive.current) setState({ loading: false, retrying: false, data, error: null });
          })
          .catch((error) => {
            if (alive.current) setState((prev) => ({ loading: false, retrying: false, data: prev.data, error }));
          })
          .finally(() => {
            inflight.current = false;
            if (queued.current) {
              queued.current = false;
              load();
            }
          });
      }, [sessionId]);
      React.useEffect(() => {
        alive.current = true;
        load();
        const timer = setInterval(load, STATUS_MS);
        return () => {
          alive.current = false;
          clearInterval(timer);
        };
      }, [load]);
      /**
       * Drop whatever the gate might be holding, then pull once more. The timer
       * alone is not enough: a slow Host answer followed by a burst of calls used
       * to leave the panel waiting for the next tick after an action or an error.
       */
      const reload = React.useCallback(() => {
        queued.current = false;
        if (inflight.current) {
          queued.current = true;
          return;
        }
        load();
      }, [load]);
      return { ...state, reload };
    }

    // --- primitives ----------------------------------------------------------

    function Switch(props) {
      const on = props.value === true;
      return h(
        'button',
        {
          type: 'button',
          role: 'switch',
          'aria-checked': on,
          'aria-label': props.label,
          onClick: () => props.onChange(!on),
          disabled: props.disabled,
          style: {
            minWidth: 44,
            height: 22,
            borderRadius: 999,
            padding: '0 9px',
            border: '1px solid ' + (on ? 'transparent' : 'var(--dsw-alias-border-l2)'),
            background: on ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-bg-layer-2)',
            color: on ? 'var(--dsw-alias-bg-base)' : 'var(--dsw-alias-label-secondary)',
            fontSize: 11,
            fontWeight: 600,
            fontFamily: 'inherit',
            cursor: props.disabled ? 'default' : 'pointer',
            flex: '0 0 auto',
          },
        },
        on ? props.onLabel : props.offLabel,
      );
    }

    function NumberField(props) {
      return h(
        'label',
        { style: { ...row, gap: 4 } },
        h('span', { style: dim }, props.label),
        h('input', {
          type: 'number',
          min: props.min,
          max: props.max,
          step: 1,
          value: props.value === undefined || props.value === null ? '' : props.value,
          placeholder: props.placeholder,
          disabled: props.disabled,
          onChange: (event) => {
            const raw = event.target.value;
            props.onChange(props.allowEmpty && raw === '' ? null : raw === '' ? 0 : Number(raw));
          },
          style: input,
        }),
      );
    }

    function SelectField(props) {
      return h(
        'label',
        { style: { ...row, gap: 4 } },
        h('span', { style: dim }, props.label),
        h(
          'select',
          {
            value: props.value,
            disabled: props.disabled,
            onChange: (event) => props.onChange(event.target.value),
            style: { ...input, width: 110 },
          },
          props.options.map((option) => h('option', { key: option.value, value: option.value }, option.label)),
        ),
      );
    }

    const CONFIG_FIELDS = ['enabled', 'mode', 'targetAgents', 'minAgents', 'maxAgents', 'autoEnableTeam', 'autoSpawn', 'autoDispatch', 'onlyWithGoal', 'qualityGate', 'releaseStale', 'forceHeadcount'];

    function pickConfig(source) {
      const picked = {};
      for (const field of CONFIG_FIELDS) {
        if (source && source[field] !== undefined) picked[field] = source[field];
      }
      return picked;
    }

    // --- config editor -------------------------------------------------------

    function ConfigEditor(props) {
      const t = props.t;
      const [draft, setDraft] = React.useState(() => pickConfig(props.config));
      const [busy, setBusy] = React.useState(false);
      const [notice, setNotice] = React.useState(null);
      const dirty = React.useRef(false);
      const seen = React.useRef(props.config);

      React.useEffect(() => {
        if (props.config && !dirty.current) {
          seen.current = props.config;
          setDraft(pickConfig(props.config));
        }
      }, [props.config]);

      const set = (key, value) => {
        dirty.current = true;
        setDraft((prev) => ({ ...prev, [key]: value }));
      };

      const commit = () => {
        const patch = pickConfig(draft);
        if (Number(patch.minAgents) > Number(patch.targetAgents)) patch.minAgents = patch.targetAgents;
        if (Number(patch.targetAgents) > Number(patch.maxAgents)) patch.maxAgents = patch.targetAgents;
        setBusy(true);
        setNotice(null);
        saveConfig(patch)
          .then((data) => {
            dirty.current = false;
            if (data.config) {
              seen.current = data.config;
              setDraft(pickConfig(data.config));
            }
            setNotice({ kind: 'ok', text: t('saved') });
            if (props.onSaved) props.onSaved(data.config);
          })
          .catch((error) => setNotice({ kind: 'error', text: t('saveFailed', { msg: failureText(t, error) }) }))
          .finally(() => setBusy(false));
      };

      const modeOptions = [
        { value: 'enforce', label: t('modeEnforce') },
        { value: 'advise', label: t('modeAdvise') },
        { value: 'dry-run', label: t('modeDry') },
      ];
      const qualityOptions = [
        { value: 'strict', label: t('qStrict') },
        { value: 'warn', label: t('qWarn') },
        { value: 'off', label: t('qOff') },
      ];

      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
        h(
          'div',
          { style: row },
          h('span', { style: text }, t('toggleEnable')),
          h(Switch, { onLabel: t('on'), offLabel: t('off'), value: draft.enabled, label: t('toggleEnable'), onChange: (value) => set('enabled', value) }),
          h('span', { style: { ...dim, marginLeft: 8 } }, t('toggleSpawn')),
          h(Switch, { onLabel: t('on'), offLabel: t('off'), value: draft.autoSpawn, label: t('toggleSpawn'), onChange: (value) => set('autoSpawn', value) }),
          h('span', { style: { ...dim, marginLeft: 8 } }, t('dispatch')),
          h(Switch, { onLabel: t('on'), offLabel: t('off'), value: draft.autoDispatch, label: t('dispatch'), onChange: (value) => set('autoDispatch', value) }),
        ),
        h(
          'div',
          { style: row },
          h('span', { style: text }, t('numbers')),
          h(NumberField, { label: t('target'), min: 1, max: 32, value: draft.targetAgents, onChange: (value) => set('targetAgents', value) }),
          h(NumberField, { label: t('floor'), min: 0, max: 32, value: draft.minAgents, onChange: (value) => set('minAgents', value) }),
          h(NumberField, { label: t('ceiling'), min: 1, max: 32, value: draft.maxAgents, onChange: (value) => set('maxAgents', value) }),
        ),
        h(
          'div',
          { style: row },
          h(SelectField, { label: t('mode'), value: draft.mode, options: modeOptions, onChange: (value) => set('mode', value) }),
          h(SelectField, { label: t('quality'), value: draft.qualityGate, options: qualityOptions, onChange: (value) => set('qualityGate', value) }),
        ),
        h(
          'div',
          { style: { ...row, gap: 16 } },
          h(
            'span',
            { style: { ...row, gap: 6 } },
            h(Switch, { onLabel: t('on'), offLabel: t('off'), value: draft.autoEnableTeam, label: t('autoTeam'), onChange: (value) => set('autoEnableTeam', value) }),
            h('span', { style: dim }, t('autoTeam')),
          ),
          h(
            'span',
            { style: { ...row, gap: 6 } },
            h(Switch, { onLabel: t('on'), offLabel: t('off'), value: draft.onlyWithGoal, label: t('onlyGoal'), onChange: (value) => set('onlyWithGoal', value) }),
            h('span', { style: dim }, t('onlyGoal')),
          ),
        ),
        h(
          'div',
          { style: { ...row, gap: 16 } },
          h(
            'span',
            { style: { ...row, gap: 6 } },
            h(Switch, { onLabel: t('on'), offLabel: t('off'), value: draft.releaseStale, label: t('releaseStale'), onChange: (value) => set('releaseStale', value) }),
            h('span', { style: dim }, t('releaseStale')),
          ),
          h(
            'span',
            { style: { ...row, gap: 6 } },
            h(Switch, { onLabel: t('on'), offLabel: t('off'), value: draft.forceHeadcount, label: t('forceHeadcount'), onChange: (value) => set('forceHeadcount', value) }),
            h('span', { style: dim }, t('forceHeadcount')),
          ),
        ),
        h(
          'div',
          { style: row },
          h('button', { type: 'button', style: primaryButton, onClick: commit, disabled: busy }, busy ? t('saving') : t('save')),
          notice ? h('span', { role: 'status', 'aria-live': 'polite', style: noticeStyle(notice.kind) }, notice.text) : null,
        ),
      );
    }

    // --- Session panel section ----------------------------------------------

    function SessionSection(props) {
      const t = props.t;
      const sessionId = props.sessionId;
      const status = useStatus(sessionId);
      const [objective, setObjective] = React.useState('');
      const [rounds, setRounds] = React.useState(null);
      const [confirm, setConfirm] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [sessionBusy, setSessionBusy] = React.useState(false);
      const [notice, setNotice] = React.useState(null);

      const data = status.data;
      const counts = data && data.counts;
      const board = data && data.board;
      const goal = data && data.goal;
      const lead = data && data.lead;

      const toggleSession = (enabled) => {
        setSessionBusy(true);
        setNotice(null);
        saveSessionEnabled(sessionId, enabled)
          .then(() => {
            setNotice({ kind: 'ok', text: t('saved') });
            status.reload();
          })
          .catch((error) => setNotice({ kind: 'error', text: t('saveFailed', { msg: failureText(t, error) }) }))
          .finally(() => setSessionBusy(false));
      };

      const runGoal = (action) => {
        setBusy(true);
        setNotice(null);
        const body = { session: sessionId, action };
        if (action === 'create') {
          body.objective = objective;
          if (rounds !== null && Number.isFinite(Number(rounds)) && Number(rounds) >= 1) body.maxGoalRounds = Number(rounds);
        }
        sendGoal(body)
          .then(() => {
            setConfirm(null);
            setNotice({ kind: 'ok', text: action === 'create' ? t('goalCreated') : t('goalActionOk') });
            status.reload();
          })
          .catch((error) => setNotice({ kind: 'error', text: t('goalFailed', { msg: failureText(t, error) }) }))
          .finally(() => setBusy(false));
      };

      const rows = [];

      if (!sessionId) {
        rows.push(h('div', { key: 'nosession', style: dim }, t('noSession')));
      } else if (status.loading && !data) {
        rows.push(h('div', { key: 'loading', style: dim }, t('loading')));
      } else if (status.error && !data) {
        // Retrying keeps the last picture on screen instead of blanking the panel.
        const retrying = status.retrying === true;
        rows.push(
          h(
            'div',
            { key: 'error', style: row },
            h('span', { style: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 13 } }, t('error') + ' · ' + failureText(t, status.error)),
            h('button', { type: 'button', style: button, disabled: retrying, onClick: () => status.reload() }, retrying ? t('retrying') : t('retry')),
          ),
        );
      }

      if (data) {
        if (!data.live) rows.push(h('div', { key: 'notlive', style: dim }, t('notLive')));
        else if (!data.lead) rows.push(h('div', { key: 'notlead', style: dim }, t('notLead')));
        if (data.live && data.lead) {
          rows.push(
            h(
              'div',
              { key: 'session-switch', style: row },
              h('span', { style: text }, t('sessionToggle')),
              h(Switch, {
                onLabel: t('on'),
                offLabel: t('off'),
                value: data.sessionEnabled === true,
                label: t('sessionToggle'),
                onChange: toggleSession,
                disabled: sessionBusy,
              }),
              h('span', { style: { ...dim, fontSize: 12 } }, t('sessionToggleHint')),
            ),
          );
        }
        if (data.live && data.lead && data.sessionEnabled === true && data.attached === false) {
          rows.push(h('div', { key: 'detached', style: dim }, t('detached')));
        }
        if (data.live && data.lead && data.sessionEnabled === false) {
          rows.push(h('div', { key: 'disabled', style: dim }, t('disabled')));
        }
      }

      if (lead && counts) {
        rows.push(
          h(
            'div',
            { key: 'roster', style: row },
            h('span', { style: text }, t('roster')),
            h('span', { style: { ...text, fontWeight: 600 } }, counts.headcount + '/' + counts.target),
            h('span', { style: chip }, t('running') + ' ' + counts.running),
            counts.provisioning > 0 ? h('span', { style: chip }, t('provisioning') + ' ' + counts.provisioning) : null,
            h('span', { style: chip }, t('idle') + ' ' + counts.idle),
            data.warming ? h('span', { style: chip }, t('warming')) : null,
            counts.underFloor
              ? h('span', { style: { ...chip, color: 'var(--dsw-alias-state-warn-primary)', borderColor: 'var(--dsw-alias-state-warn-primary)' } }, t('underFloor'))
              : null,
          ),
        );
      }
      if (lead && board) {
        rows.push(
          h(
            'div',
            { key: 'board', style: row },
            h('span', { style: text }, t('board')),
            h('span', { style: chip }, t('ready') + ' ' + board.ready),
            h('span', { style: chip }, t('inProgress') + ' ' + board.inProgress),
            h('span', { style: chip }, t('completed') + ' ' + board.completed),
            data.teamEnabled
              ? h('span', { style: { ...chip, color: 'var(--dsw-alias-state-success-primary)' } }, t('teamOn'))
              : h('span', { style: chip }, t('teamOff')),
          ),
        );
      }

      if (lead && data) {
        rows.push(
          h(
            'div',
            { key: 'goal', style: { display: 'flex', flexDirection: 'column', gap: 2 } },
            h(
              'div',
              { style: row },
              h('span', { style: text }, t('goalPhase')),
              goal
                ? h('span', { style: { ...text, fontWeight: 600, maxWidth: 240, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, goal.objective)
                : h('span', { style: dim }, t('noGoal')),
              goal ? h('span', { style: chip }, goal.phase) : null,
              goal
                ? h('span', { style: chip }, t('goalRounds', { n: goal.roundsStarted, max: goal.maxGoalRounds ? goal.maxGoalRounds : t('roundsUnlimited') }))
                : null,
              goal && goal.activation === 'disarmed'
                ? h('span', { style: { ...chip, color: 'var(--dsw-alias-state-warn-primary)' } }, t('disarmed'))
                : null,
            ),
            goal && goal.blockedReason ? h('div', { style: { ...dim, color: 'var(--dsw-alias-state-warn-primary)' } }, t('blockedReason', { msg: goal.blockedReason })) : null,
          ),
        );

        if (!goal) {
          rows.push(
            h(
              'div',
              { key: 'goalmake', style: { display: 'flex', flexDirection: 'column', gap: 4 } },
              h('div', { style: dim }, t('goalTitle')),
              h('input', {
                type: 'text',
                value: objective,
                placeholder: t('objectivePlaceholder'),
                onChange: (event) => setObjective(event.target.value),
                style: { ...input, width: '100%', boxSizing: 'border-box' },
              }),
              h(
                'div',
                { style: row },
                h(NumberField, { label: t('roundsLabel'), min: 1, max: 1000, value: rounds, allowEmpty: true, placeholder: '256', onChange: setRounds }),
                h(
                  'button',
                  { type: 'button', style: primaryButton, disabled: busy || objective.trim().length < 4, onClick: () => runGoal('create') },
                  busy ? t('creating') : t('createGoal'),
                ),
              ),
              h('div', { style: { ...dim, fontSize: 12 } }, t('roundsHint')),
            ),
          );
        } else if (goal.phase === 'active') {
          rows.push(
            h(
              'div',
              { key: 'active', style: row },
              goal.activation === 'disarmed'
                ? h('button', { type: 'button', style: primaryButton, disabled: busy, onClick: () => runGoal('resume') }, t('resume'))
                : null,
              h('button', { type: 'button', style: button, disabled: busy, onClick: () => runGoal('pause') }, t('pause')),
              h(
                'button',
                {
                  type: 'button',
                  style: confirm === 'complete' ? { ...button, borderColor: 'var(--dsw-alias-state-warn-primary)' } : button,
                  disabled: busy,
                  onClick: () => (confirm === 'complete' ? runGoal('complete') : setConfirm('complete')),
                },
                confirm === 'complete' ? t('confirmComplete') : t('complete'),
              ),
              confirm === 'complete' ? h('button', { type: 'button', style: button, onClick: () => setConfirm(null) }, t('cancel')) : null,
            ),
          );
        } else if (goal.phase === 'paused' || goal.phase === 'blocked') {
          rows.push(
            h(
              'div',
              { key: 'resume', style: row },
              h('button', { type: 'button', style: primaryButton, disabled: busy, onClick: () => runGoal('resume') }, t('resume')),
              h(
                'button',
                {
                  type: 'button',
                  style: confirm === 'clear' ? { ...button, borderColor: 'var(--dsw-alias-state-warn-primary)' } : button,
                  disabled: busy,
                  onClick: () => (confirm === 'clear' ? runGoal('clear') : setConfirm('clear')),
                },
                confirm === 'clear' ? t('confirmClear') : t('clear'),
              ),
              confirm === 'clear' ? h('button', { type: 'button', style: button, onClick: () => setConfirm(null) }, t('cancel')) : null,
            ),
          );
        } else {
          // complete (or any terminal phase): offer a clean slate
          rows.push(
            h(
              'div',
              { key: 'terminal', style: row },
              h(
                'button',
                {
                  type: 'button',
                  style: confirm === 'clear' ? { ...button, borderColor: 'var(--dsw-alias-state-warn-primary)' } : button,
                  disabled: busy,
                  onClick: () => (confirm === 'clear' ? runGoal('clear') : setConfirm('clear')),
                },
                confirm === 'clear' ? t('confirmClear') : t('clear'),
              ),
              confirm === 'clear' ? h('button', { type: 'button', style: button, onClick: () => setConfirm(null) }, t('cancel')) : null,
            ),
          );
        }
      }

      if (lead && data && data.config) {
        rows.push(
          h(
            'details',
            { key: 'advanced', style: { marginTop: 2 } },
            h('summary', { style: { ...dim, cursor: 'pointer' } }, t('advanced')),
            h('div', { style: { paddingTop: 8 } }, h(ConfigEditor, { t, config: data.config, onSaved: () => status.reload() })),
          ),
        );
      }

      if (notice) {
        rows.push(h('div', { key: 'notice', role: 'status', 'aria-live': 'polite', style: noticeStyle(notice.kind) }, notice.text));
      }
      if (status.error && data) {
        rows.push(
          h(
            'div',
            { key: 'transient', style: row },
            h('span', { style: { ...dim, fontSize: 12 } }, t('error') + ' · ' + failureText(t, status.error)),
            h('button', { type: 'button', style: button, onClick: () => status.reload() }, t('retry')),
          ),
        );
      }

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8, padding: '4px 0' } }, rows);
    }

    // --- plugin page block ---------------------------------------------------

    function BundleConfig(props) {
      const t = props.t;
      const view = props.view === 'summary' ? 'summary' : 'page';
      const [config, setConfig] = React.useState(null);
      const [error, setError] = React.useState(null);
      const [attempt, setAttempt] = React.useState(0);

      React.useEffect(() => {
        let alive = true;
        setError(null);
        loadStatus('')
          .then((data) => {
            if (alive) setConfig(data.config || null);
          })
          .catch((reason) => {
            if (alive) setError(reason);
          });
        return () => {
          alive = false;
        };
      }, [attempt]);

      if (view === 'summary') return h('div', { style: dim }, t('subtitle'));

      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 10, padding: '8px 0' } },
        h('div', { style: dim }, t('subtitle')),
        h('div', { style: { ...dim, fontSize: 12 } }, t('pageHint')),
        error
          ? h(
              'div',
              { style: row },
              h('span', { style: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 13 } }, t('error') + ' · ' + failureText(t, error)),
              h('button', { type: 'button', style: button, onClick: () => setAttempt((n) => n + 1) }, t('retry')),
            )
          : null,
        config
          ? h(ConfigEditor, {
              t,
              config,
              onSaved: () => {
                // The Host restarts on an ordinary config change; refetch once it is back.
                setTimeout(() => setAttempt((n) => n + 1), 1500);
              },
            })
          : error
            ? null
            : h('div', { style: dim }, t('loading')),
      );
    }

    // --- registration --------------------------------------------------------

    /** Transport helpers, exported so the smoke tests exercise the real URLs. */
    const helpers = { loadStatus, saveConfig, sendGoal, saveSessionEnabled, API };

    /**
     * The module loader hands this factory to a wrapper that builds the export
     * object itself, so only hooks it knows about are honoured. Registration
     * therefore lives in `apply`, which injects the slot and locale services
     * the package declares in `dsh.client.inject`.
     */
    return {
      __helpers: helpers,
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.inject(['slots', 'locale'], (scope) => {
          const slots = scope?.slots;
          const locale = scope?.locale;
          if (!slots || typeof slots.register !== 'function') {
            console.warn('[swarm-governor] slots service unavailable; Session panel and plugin page stay hidden');
            return;
          }
          let tr = null;
          if (locale && typeof locale.register === 'function') {
            locale.register(NS, { zh, en });
            try {
              tr = locale.bind(NS);
            } catch {
              tr = null;
            }
          }
          if (typeof tr !== 'function') tr = tFactory(zh);

          slots.inject('conversation.session.panel.section', () =>
            slots.register(
              { name: 'conversation.session.panel.section', id: SECTION_ID, order: 10, label: () => tr('section'), locale: NS },
              (props) => h(SessionSection, { ...props, t: tr }),
            ),
          );

          slots.inject('plugins.bundle.config', () =>
            slots.register(
              { name: 'plugins.bundle.config', key: BUNDLE_KEY, locale: NS },
              (props) => h(BundleConfig, { ...props, t: tr }),
            ),
          );
        });
      },
    };
  },
});
