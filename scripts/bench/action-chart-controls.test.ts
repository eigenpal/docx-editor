import { expect, spyOn, test } from 'bun:test';
import {
  createDocxEditor,
  type DocxEditorInstance,
} from '../../packages/core/src/editor/docx-editor.ts';
import {
  docx,
  paragraph,
} from '../../packages/core/src/editor/__tests__/paginated-surface-fixtures.ts';
import {
  runToolbarCommand,
  toolbarCommandState,
  toolbarCommandStates,
} from '../../packages/core/src/editor/toolbar-commands.ts';
import {
  readChartAppearance,
  readSelectedChart,
  editSelectedChartData,
} from '../../packages/core/src/editor/selected-chart.ts';
import { callerSite, checked, editorFrameLocations, recordCaller } from './action-evidence.ts';

function open() {
  const editor = createDocxEditor({
    container: document.createElement('div'),
    fonts: [],
    document: docx(paragraph('body')),
    mode: 'edit',
  });
  return {
    editor,
    [Symbol.dispose]() {
      editor.destroy();
    },
  };
}

function reads(editor: DocxEditorInstance) {
  const original = editor.query.bind(editor);
  const calls: { type: string; stack: string }[] = [];
  const query = spyOn(editor, 'query').mockImplementation((arg) => {
    const value = original(arg);
    if (arg.type === 'chartData' || arg.type === 'chartFormat') {
      const stack = new Error().stack;
      const site = ['selected-chart', 'object-chrome-slots']
        .map((file) => callerSite(stack, 'packages/core/src/editor/' + file + '.ts'))
        .find(Boolean);
      if (site) recordCaller(site, 'query:' + arg.type);
      calls.push({ type: arg.type, stack: stack ?? '' });
    }
    return value;
  });
  return {
    expectCalls(expected: string[], action: string) {
      const observed = calls.splice(0);
      const actual = observed.map(({ type }) => type);
      for (const type of new Set(actual)) {
        const limit = expected.filter((name) => name === type).length;
        const matching = observed.filter((call) => call.type === type);
        if (matching.length <= limit) continue;
        const callers = matching.flatMap((call) => editorFrameLocations(call.stack));
        expect(matching.length, [action, type, ...callers].join(' ')).toBeLessThanOrEqual(limit);
      }
      expect(actual, action).toEqual(expected);
    },
    [Symbol.dispose]() {
      query.mockRestore();
    },
  };
}

const controls = [
  'chart.title',
  'chart.type',
  'chart.categoryAxisTitle',
  'chart.valueAxisTitle',
  'chart.dataLabels',
  'chart.legend',
  'chart.gridlines',
  'chart.axes',
  'chart.seriesColor',
  'chart.data',
] as const;

// The chart part c:chartSpace (CT_ChartSpace, ECMA-376 Part 1 §21.2.2.29)
// contains c:chart (CT_Chart, §21.2.2.27) and c:plotArea (CT_PlotArea,
// §21.2.2.145). Check c:barChart (CT_BarChart, §21.2.2.16) and c:pieChart
// (CT_PieChart, §21.2.2.141) through actual control actions.
test('chart control read limits for a selected chart', () => {
  using mounted = open();
  const { editor } = mounted;
  using probe = reads(editor);
  const snapshot = editor.snapshot();
  expect(readSelectedChart(editor, snapshot.chart, snapshot).chart).toBeNull();
  expect(editSelectedChartData(editor, null, { type: 'addCategory', label: 'No chart' }).ok).toBe(
    false
  );
  expect(toolbarCommandStates(editor, controls).every((slot) => !slot.enabled)).toBe(true);
  expect(
    runToolbarCommand(editor, 'chart.data', { type: 'addCategory', label: 'No chart' }).ok
  ).toBe(false);
  probe.expectCalls([], 'empty selection');
  using commands = spyOn(editor, 'exec');
  expect(runToolbarCommand(editor, 'insert.chart', 'columnClustered')).toMatchObject({ ok: true });
  const selected = editor.snapshot();
  expect(selected.chart).not.toBeNull();
  const view = readSelectedChart(editor, selected.chart, selected);
  expect(view.data?.categories.length).toBeGreaterThan(0);
  expect(view.format?.type).toBe('columnClustered');
  probe.expectCalls(['chartData', 'chartFormat'], 'read selected chart');
  const appearance = readChartAppearance(editor, selected.chart);
  expect(appearance.format).toEqual(view.format);
  expect(appearance.format).not.toBe(view.format);
  expect(readChartAppearance(editor, selected.chart).format).toBe(appearance.format);
  expect(Object.isFrozen(appearance.format)).toBe(true);
  expect(Object.isFrozen(appearance.format!.axisTitles)).toBe(true);
  expect(Object.isFrozen(appearance.format!.colors)).toBe(true);
  expect(Object.isFrozen(appearance.format!.colors[0])).toBe(true);
  expect(Object.isFrozen(appearance.format!.colors[0]!.automatic)).toBe(true);
  expect(appearance.seriesCount).toBe(view.data!.series.length);
  probe.expectCalls([], 'read selected appearance');
  const first = toolbarCommandStates(editor, controls);
  expect(first.every((slot) => slot.enabled)).toBe(true);
  expect(toolbarCommandStates(editor, controls)).toEqual(first);
  probe.expectCalls([], 'two toolbar renders');
  const fresh = () => {
    const snapshot = editor.snapshot();
    const latest = readSelectedChart(editor, snapshot.chart, snapshot);
    const shown = readChartAppearance(editor, snapshot.chart);
    expect(shown.format).toEqual(latest.format);
    expect(shown.seriesCount).toBe(latest.data!.series.length);
    const states = toolbarCommandStates(editor, controls);
    const value = (id: (typeof controls)[number]) => states.find((state) => state.id === id)!;
    expect(value('chart.type').value).toBe(latest.format?.type ?? '');
    expect(value('chart.title').value).toBe(latest.format?.title ?? '');
    expect(value('chart.legend').value).toBe(latest.format?.legend);
    expect(value('chart.axes').active).toBe(latest.format?.axes === true);
    expect(value('chart.gridlines').active).toBe(latest.format?.gridlines === true);
    expect(value('chart.dataLabels').active).toBe(latest.format?.dataLabels === true);
    expect(value('chart.categoryAxisTitle').value).toBe(latest.format?.axisTitles?.category ?? '');
    expect(value('chart.valueAxisTitle').value).toBe(latest.format?.axisTitles?.value ?? '');
    expect(value('chart.data').enabled).toBe(latest.canEditData);
    probe.expectCalls(['chartData', 'chartFormat'], 'compare chart controls with fresh queries');
    return latest;
  };
  // c:title (CT_Title, §21.2.2.210), c:catAx (CT_CatAx, §21.2.2.25)
  // and c:valAx (CT_ValAx, §21.2.2.226) carry independent titles.
  for (const [slot, title] of [
    ['chart.title', 'Totals'],
    ['chart.categoryAxisTitle', 'Quarter'],
    ['chart.valueAxisTitle', 'Count'],
  ] as const) {
    expect(runToolbarCommand(editor, slot, title).ok, slot).toBe(true);
    expect(toolbarCommandState(editor, slot).value).toBe(title);
    probe.expectCalls(['chartFormat'], slot);
    fresh();
  }
  // c:legendPos (CT_LegendPos, §21.2.2.95), c:dLbls (CT_DLbls,
  // §21.2.2.49), and c:majorGridlines (CT_ChartLines, §21.2.2.100).
  for (const id of ['chart.dataLabels', 'chart.gridlines', 'chart.axes'] as const) {
    const before = toolbarCommandState(editor, id).active;
    expect(runToolbarCommand(editor, id).ok, id).toBe(true);
    expect(toolbarCommandState(editor, id).active).toBe(!before);
    probe.expectCalls(['chartFormat'], id);
    fresh();
  }
  expect(toolbarCommandState(editor, 'chart.gridlines').enabled).toBe(false);
  expect(runToolbarCommand(editor, 'chart.legend', 'top').ok).toBe(true);
  probe.expectCalls(['chartFormat'], 'chart.legend');
  expect(fresh().format?.legend).toBe('top');
  // c:ser (CT_BarSer, §21.2.2.170) stores a color in c:spPr
  // (CT_ShapeProperties, §21.2.2.197). c:cat (CT_AxDataSource,
  // §21.2.2.24) contains labels in c:v (ST_Xstring, §21.2.2.223).
  expect(runToolbarCommand(editor, 'chart.seriesColor', { index: 0, color: 'accent2' }).ok).toBe(
    true
  );
  probe.expectCalls(['chartFormat'], 'chart.seriesColor');
  expect(fresh().format?.colors[0]?.color).toMatchObject({ theme: 'accent2' });
  expect(runToolbarCommand(editor, 'chart.data', { type: 'addCategory', label: 'July' }).ok).toBe(
    true
  );
  probe.expectCalls(['chartData'], 'chart.data');
  expect(fresh().data?.categories.at(-1)?.label).toBe('July');
  expect(
    editSelectedChartData(editor, editor.snapshot().chart, { type: 'addCategory', label: 'August' })
      .ok
  ).toBe(true);
  probe.expectCalls(['chartData'], 'editSelectedChartData');
  expect(fresh().data?.categories.at(-1)?.label).toBe('August');
  expect(runToolbarCommand(editor, 'chart.type', 'pie').ok).toBe(true);
  probe.expectCalls(['chartFormat'], 'chart.type');
  expect(fresh().format?.type).toBe('pie');
  // The old selection references the same drawing. Read its current
  // c:pieChart (CT_PieChart, §21.2.2.141), never the saved column format.
  expect(readChartAppearance(editor, selected.chart).format?.type).toBe('pie');
  expect(appearance.format!.type).toBe('columnClustered');
  probe.expectCalls(['chartData', 'chartFormat'], 'stale selection');
  expect(toolbarCommandState(editor, 'chart.axes')).toMatchObject({
    enabled: false,
    disabledReason: 'chart.errors.noAxes',
  });
  expect(runToolbarCommand(editor, 'chart.axes')).toMatchObject({ ok: false, code: 'unsupported' });
  probe.expectCalls(['chartFormat'], 'disabled chart.axes');
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(fresh().format?.type).toBe('columnClustered');
  expect(editor.exec({ type: 'redo' }).ok).toBe(true);
  expect(fresh().format?.type).toBe('pie');
  expect(editor.exec({ type: 'setEditingMode', mode: 'viewing' }).ok).toBe(true);
  expect(toolbarCommandStates(editor, controls).every((slot) => !slot.enabled)).toBe(true);
  probe.expectCalls([], 'view chart controls');
  const ran = new Set(commands.mock.calls.map(([command]) => command.type));
  const actions = [
    'insertChart',
    'setChartFormat',
    'setChartData',
    'setChartType',
    'setChartColor',
  ] as const;
  for (const action of actions) expect(ran.has(action), action).toBe(true);
  checked('chartControls', [
    ...actions.map((action) => 'command:' + action),
    'toolbar:insert.chart:control',
    ...controls.map((slot) => 'toolbar:' + slot + ':control'),
    'query:chartData',
    'query:chartFormat',
  ]);
});

// A wrapper can forward a native snapshot and still implement its own
// queries. A selected chart alone must never authorize its toolbar.
test('chart control read limits keep independent hosts and snapshot owners separate', () => {
  using native = open();
  const { editor } = native;
  expect(editor.exec({ type: 'insertChart', chartType: 'columnClustered' }).ok).toBe(true);
  const wrapper: DocxEditorInstance = Object.create(editor);
  const requested: string[] = [];
  Object.defineProperty(wrapper, 'query', {
    value: (query: { type: string }) => {
      requested.push(query.type);
      return { ok: false, reason: 'chart.errors.noChart' };
    },
  });
  expect(toolbarCommandState(wrapper, 'chart.data').enabled).toBe(false);
  expect(toolbarCommandState(wrapper, 'chart.title').enabled).toBe(false);
  expect(requested).toEqual(['chartData', 'chartFormat', 'chartData', 'chartFormat']);
  requested.length = 0;
  expect(readChartAppearance(wrapper, editor.snapshot().chart)).toEqual({
    format: null,
    seriesCount: 0,
  });
  expect(requested).toEqual(['chartData', 'chartFormat']);
  expect(toolbarCommandState(editor, 'chart.title').enabled).toBe(true);
  checked('chartHosts', [
    'command:insertChart',
    'toolbar:chart.data:control',
    'toolbar:chart.title:control',
  ]);
});
