import { useEffect, useRef, useState } from 'react';
import { packagedFonts } from '@docx-editor.dev/fonts';
import { emojiFonts } from '@docx-editor.dev/fonts/emoji';
import { googleFonts } from '@docx-editor.dev/fonts/google';
import { DocxEditor, useDocxEditor, useFonts } from '@docx-editor.dev/react';
import { mountRefreshDemoControls } from '../../shared/refresh-demo-controls';
import { refreshFixture } from '../../shared/refresh-demo-fixture';
import '../../shared/refresh-demo.css';

function Controls() {
  const editor = useDocxEditor();
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (editor && root.current) return mountRefreshDemoControls(root.current, editor);
  }, [editor]);
  return <section ref={root} className="refresh-demo-panel" />;
}
export function RefreshDemo() {
  const [document] = useState(refreshFixture);
  // Font files give the same line and page breaks for every reader.
  const fonts = useFonts(packagedFonts(), googleFonts(), emojiFonts());
  return (
    <div className="docx-editor refresh-demo">
      <DocxEditor.Root document={document} fonts={fonts} mode="edit">
        <Controls />
        <DocxEditor.Toolbar>
          <DocxEditor.LoadingBar />
        </DocxEditor.Toolbar>
        <DocxEditor.Viewport style={{ flex: 1, minHeight: 0 }}>
          <DocxEditor.Content />
        </DocxEditor.Viewport>
      </DocxEditor.Root>
    </div>
  );
}
