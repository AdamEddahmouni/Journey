import type { DiscoveryResult } from '@journey/core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ApplicationMapView } from './ApplicationMap.js';

const discovery: DiscoveryResult = {
  startUrl: 'http://localhost:3000/',
  pages: [
    {
      url: 'http://localhost:3000/',
      parentUrl: null,
      depth: 0,
      title: 'Home',
      headings: ['Welcome'],
      headingDetails: [{ text: 'Welcome', level: 1, top: 80 }],
      landmarks: [{ role: 'main', name: '' }],
      elements: [
        {
          role: 'textbox',
          name: 'Email',
          text: 'Email',
          sensitive: false,
          href: null,
          tag: 'input',
          inputType: 'email',
          disabled: false,
          inViewport: true,
          unique: true,
          targetable: true,
          nameTruncated: false,
          section: 'main',
          top: 200,
          state: {},
        },
        {
          role: 'button',
          name: 'Delete account',
          text: 'Delete account',
          sensitive: true,
          href: null,
          tag: 'button',
          inputType: null,
          disabled: false,
          inViewport: true,
          unique: true,
          targetable: true,
          nameTruncated: false,
          section: 'main',
          top: 260,
          state: {},
        },
        {
          role: 'tab',
          name: 'Settings',
          text: 'Settings',
          sensitive: false,
          href: null,
          tag: 'button',
          inputType: null,
          disabled: false,
          inViewport: true,
          unique: true,
          targetable: true,
          nameTruncated: false,
          section: 'main',
          top: 300,
          state: { selected: false },
        },
      ],
      links: ['http://localhost:3000/docs'],
      views: [
        {
          id: 'view-1',
          name: 'Settings',
          kind: 'tabpanel',
          control: { role: 'tab', name: 'Settings' },
          active: false,
          elements: [],
        },
      ],
      dynamic: false,
      settleMs: 0,
      viewport: { width: 1_440, height: 900 },
    },
    {
      url: 'http://localhost:3000/docs',
      parentUrl: 'http://localhost:3000/',
      depth: 1,
      title: 'Docs',
      headings: [],
      headingDetails: [],
      landmarks: [],
      elements: [],
      links: [],
      dynamic: false,
      settleMs: 0,
      viewport: { width: 1_440, height: 900 },
    },
  ],
};

describe('ApplicationMapView', () => {
  it('shows pages, views, safety classification and planned routes', () => {
    const markup = renderToStaticMarkup(
      createElement(ApplicationMapView, {
        discovery,
        planned: new Set(['/']),
        excluded: new Set<string>(),
        onToggleExcluded: () => {},
        onAddStep: () => {},
      }),
    );
    expect(markup).toContain('2 pages');
    expect(markup).toContain('3 controls');
    expect(markup).toContain('1 blocked by safety');
    expect(markup).toContain('opening page');
    expect(markup).toContain('planned');
    expect(markup).toContain('tabpanel: Settings (hidden, 0)');
    expect(markup).toContain('blocked by safety');
    expect(markup).toContain('aria-label="Exclude Email"');
    // No grounded step for a consequential control.
    expect(markup).not.toContain('Add a click step for Delete account');
    expect(markup).toContain('Add a focus step for Email');
  });

  it('marks excluded controls and hides their include action', () => {
    const excluded = new Set([
      JSON.stringify({ strategy: 'role', role: 'textbox', name: 'Email' }),
    ]);
    const markup = renderToStaticMarkup(
      createElement(ApplicationMapView, {
        discovery,
        planned: new Set<string>(),
        excluded,
        onToggleExcluded: () => {},
        onAddStep: () => {},
      }),
    );
    expect(markup).toMatch(/aria-label="Exclude Email"[^>]*checked=""/);
    expect(markup).not.toContain('Add a focus step for Email');
  });
});
