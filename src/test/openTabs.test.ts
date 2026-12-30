import assert from 'node:assert'
import { describe, it } from 'node:test'
import { collectOpenFileTabUris } from '../openTabs'

interface FakeUri {
  scheme: string
  fsPath: string
}

class FakeTabInputText {
  constructor(public readonly uri: FakeUri) {}
}

class FakeTabInputDiff {
  constructor(
    public readonly original: FakeUri,
    public readonly modified: FakeUri
  ) {}
}

describe('openTabs', () => {
  it('collects unique file URIs across tab groups and skips untitled and non-file tabs', () => {
    const tabGroups = [
      {
        tabs: [
          { input: new FakeTabInputText({ scheme: 'file', fsPath: '/proj/src/a.ts' }) },
          { input: new FakeTabInputText({ scheme: 'untitled', fsPath: 'Untitled-1' }) },
          { input: new FakeTabInputText({ scheme: 'output', fsPath: 'extension-output' }) },
          {
            input: new FakeTabInputDiff(
              { scheme: 'file', fsPath: '/proj/src/diff1.ts' },
              { scheme: 'file', fsPath: '/proj/src/diff2.ts' }
            )
          }
        ]
      },
      {
        tabs: [
          { input: new FakeTabInputText({ scheme: 'file', fsPath: '/proj/src/a.ts' }) },
          { input: new FakeTabInputText({ scheme: 'file', fsPath: '/proj/src/b.ts' }) },
          { input: undefined }
        ]
      }
    ]

    const uris = collectOpenFileTabUris(
      tabGroups,
      (input): input is FakeTabInputText => input instanceof FakeTabInputText
    )
    assert.deepStrictEqual(
      uris.map((u) => u.fsPath),
      ['/proj/src/a.ts', '/proj/src/b.ts']
    )
  })
})
