// The existing project and editor assertions use the Simplified Chinese catalog.
// Match editor-fixture.mjs on all build hosts, independent of the developer's OS.
Object.defineProperty(navigator, 'languages', { value: ['zh-CN'], configurable: true });
