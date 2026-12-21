import type { ListenerSite } from './action-sites.ts';

export interface ListenerReport {
  total: number;
  unresolved: number;
  unregistered: number;
  unverified: number;
  warnings: string[];
}

export function listenerReport(): ListenerReport {
  return { total: 0, unresolved: 0, unregistered: 0, unverified: 0, warnings: [] };
}

// A check witnesses a callback. It cannot prove which of its event bindings ran.
export function inspectListeners(
  report: ListenerReport,
  file: string,
  listeners: readonly ListenerSite[],
  registered: readonly string[],
  verified: ReadonlySet<string>
) {
  for (const { line, event, callback } of listeners) {
    ++report.total;
    const site = 'packages/core/src/editor/' + file + ':' + line;
    const label = event + ' listener' + (callback ? ' (' + callback + ')' : '') + ' at ' + site;
    if (!callback || event === 'dynamic') {
      ++report.unresolved;
      report.warnings.push('Unresolved ' + label + '. Check the event and callback binding.');
    } else if (!registered.includes(callback)) {
      ++report.unregistered;
      report.warnings.push(
        'Unregistered ' + label + '. Add the callback to action-handlers.json and test it.'
      );
    } else if (!verified.has('handler:' + file + ':' + callback)) {
      ++report.unverified;
      report.warnings.push(
        'No callback evidence for ' + label + '. Check the runner and cases in action-cases.json.'
      );
    }
  }
}

export function describeListeners(report: ListenerReport) {
  return (
    report.total +
    ' editor input registrations. ' +
    report.unresolved +
    ' unresolved, ' +
    report.unregistered +
    ' without a registered handler, ' +
    report.unverified +
    ' with a registered handler but no evidence in this run.'
  );
}
