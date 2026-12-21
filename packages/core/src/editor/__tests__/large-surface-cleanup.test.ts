import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { mountTestSurface } from './large-surface-cleanup.ts';

test('a failed setup releases an attached host and any owner it acquired', () => {
  for (const acquire of [false, true]) {
    const host = document.createElement('div');
    let destroyed = 0;
    expect(() =>
      mountTestSurface(host, (own) => {
        expect(host.isConnected).toBe(true);
        if (acquire)
          own({
            destroy: () => {
              destroyed++;
            },
          });
        throw new Error('incomplete setup');
      })
    ).toThrow('incomplete setup');
    expect(host.isConnected).toBe(false);
    expect(destroyed).toBe(Number(acquire));
  }
});

test('a failed fixture copy releases the owner and host', () => {
  const host = document.createElement('div');
  let destroyed = 0;
  expect(() =>
    mountTestSurface(host, (own) => {
      own({
        destroy: () => {
          destroyed++;
        },
      });
      return {
        get value() {
          throw new Error('incomplete result');
        },
      };
    })
  ).toThrow('incomplete result');
  expect(host.isConnected).toBe(false);
  expect(destroyed).toBe(1);
});

test('closing a comparison preserves the active selection and releases each owner once', () => {
  const active = document.createElement('div');
  const cold = document.createElement('div');
  const selection = document.getSelection()!;
  const closed: string[] = [];
  {
    using first = mountTestSurface(active, (own) => {
      own({
        destroy: () => {
          closed.push('active');
        },
      });
      return { text: active.appendChild(document.createTextNode('Original')) };
    });
    selection.collapse(first.text, 2);
    {
      using comparison = mountTestSurface(cold, (own) => {
        own({
          destroy: () => {
            closed.push('comparison');
          },
        });
        return { host: cold };
      });
      expect(comparison.host.isConnected).toBe(true);
    }
    expect(cold.isConnected).toBe(false);
    expect(closed).toEqual(['comparison']);
    expect(selection.anchorNode).toBe(first.text);
    expect(selection.anchorOffset).toBe(2);
  }
  expect(active.isConnected).toBe(false);
  expect(closed).toEqual(['comparison', 'active']);
  expect(selection.rangeCount).toBe(0);
});

test('a failing owner cannot leave a host attached', () => {
  const host = document.createElement('div');
  const fixture = mountTestSurface(host, (own) => {
    own({
      destroy() {
        throw new Error('failed release');
      },
    });
    return {};
  });
  expect(() => fixture[Symbol.dispose]()).toThrow('failed release');
  expect(host.isConnected).toBe(false);
});
