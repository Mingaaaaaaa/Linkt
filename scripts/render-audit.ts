import { snapshotCanvas } from '../src/canvas/components/ai/frame/snapshot';
import { loadRough, Renderer } from '../src/canvas/Renderer';
import {
  copySelectedToPNG,
  copySelectedToSVG,
  exportBounds,
  exportToPNG,
  exportToSVG,
} from '../src/canvas/utils/exportUtils';

async function run() {
  await loadRough();
  document.documentElement.dataset.theme = 'light';
  document.body.style.cssText =
    'font:14px sans-serif;color:#344054;margin:18px;background:#f2f4f7';
  const sprite = document.createElement('canvas');
  sprite.width = 80;
  sprite.height = 60;
  const paint = sprite.getContext('2d');
  if (!paint) throw new Error('Canvas unavailable');
  paint.fillStyle = '#e45368';
  paint.fillRect(0, 0, 80, 60);
  paint.fillStyle = 'white';
  paint.fillRect(35, 10, 10, 40);
  paint.fillRect(20, 25, 40, 10);
  const samples = [
    { type: 'rectangle', angle: 0.33, opacity: 60 },
    { type: 'ellipse', backgroundColor: '#6bc696' },
    { type: 'diamond', backgroundColor: '#f6bd60' },
    {
      type: 'line',
      points: [
        [0, 60],
        [40, 0],
        [80, 60],
      ],
    },
    {
      type: 'arrow',
      points: [
        [80, 0],
        [80, 48],
        [0, 48],
      ],
    },
    { type: 'text', text: 'Linkt\n绘图', textAlign: 'center' },
    {
      type: 'freeDraw',
      points: [
        [0, 50],
        [15, 5],
        [40, 55],
        [65, 5],
        [80, 50],
        [0, 50],
      ],
    },
    { type: 'image', dataURL: sprite.toDataURL() },
    {
      type: 'line',
      points: [
        [0, 60],
        [40, 0],
        [80, 60],
        [0, 60],
      ],
      backgroundColor: '#6bc696',
    },
  ];
  const elements = samples.map((sample, index) => ({
    id: `figure-${index}`,
    x: index * 104 + 12,
    y: 20,
    width: 80,
    height: 60,
    strokeColor: '#223655',
    backgroundColor: '#82b2ff',
    strokeWidth: 3,
    opacity: 100,
    angle: 0,
    roughness: 0,
    fillStyle: 'solid',
    seed: 42,
    ...sample,
  }));
  const appState = {
    zoom: { value: 1 },
    scrollX: 0,
    scrollY: 0,
    selectedElementIds: {},
    showGrid: false,
    viewBackgroundColor: '#ffffff',
  };
  const options = {
    appState,
    elements,
    exportPadding: 20,
    exportBackground: true,
  };
  const labels = [
    '矩形',
    '椭圆',
    '菱形',
    '折线',
    '箭头',
    '文字',
    '画笔',
    '图片',
    '闭合线',
  ];
  const table = document.createElement('div');
  table.style.cssText =
    'display:grid;grid-template-columns:85px 952px;align-items:center;gap:10px';
  document.body.append(table);
  const header = document.createElement('div');
  header.style.cssText = 'display:flex;justify-content:space-around';
  for (const name of labels) {
    const label = document.createElement('b');
    label.textContent = name;
    header.append(label);
  }
  table.append(document.createElement('span'), header);
  const results = {};
  const row = async (label, source) => {
    const image = new Image();
    image.src = source;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d');
    context.fillStyle = 'white';
    context.fillRect(0, 0, image.width, image.height);
    context.drawImage(image, 0, 0);
    const title = document.createElement('strong');
    title.textContent = label;
    table.append(title, canvas);
    results[label] = labels.map((_, index) => {
      const pixels = context.getImageData(index * 104 + 10, 4, 100, 92).data;
      let count = 0;
      for (let offset = 0; offset < pixels.length; offset += 4)
        if (
          pixels[offset] < 245 ||
          pixels[offset + 1] < 245 ||
          pixels[offset + 2] < 245
        )
          count++;
      return count;
    });
  };
  const base = document.createElement('canvas');
  base.width = 952;
  base.height = 100;
  new Renderer(base).render(elements, { ...appState, scrollX: 8 });
  const context = base.getContext('2d');
  const start = performance.now();
  while (context.getImageData(760, 30, 1, 1).data[0] !== 228) {
    if (performance.now() - start > 3000) throw new Error('画板图片未绘制');
    await new Promise(requestAnimationFrame);
  }
  await row('画板', base.toDataURL());
  let download: Promise<Blob> | undefined;
  let svg = '';
  HTMLAnchorElement.prototype.click = function () {
    download = fetch(this.href).then((response) => response.blob());
  };
  const downloaded = async () => {
    const pending = download;
    download = undefined;
    if (!pending) throw new Error('没有下载文件');
    return pending;
  };
  let clipboardPNG: Blob | undefined;
  Object.defineProperty(navigator, 'clipboard', {
    value: {
      write: async ([item]) => {
        clipboardPNG = await item.getType('image/png');
        throw new DOMException('模拟剪贴板拒绝', 'NotAllowedError');
      },
      writeText: async (text) => {
        svg = text;
      },
    },
  });
  await exportToPNG(options);
  const png = await downloaded();
  const pngURL = URL.createObjectURL(png);
  await row('PNG', pngURL);
  URL.revokeObjectURL(pngURL);
  await row(
    'AI 截图',
    (await snapshotCanvas(elements, { padding: 20 })).dataURL,
  );
  await copySelectedToSVG(options);
  await row(
    'SVG',
    `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
  );
  for (const output of ['PNG', 'AI 截图', 'SVG'])
    for (const [index, count] of results[output].entries()) {
      if (!count || Math.abs(count / results.画板[index] - 1) > 0.18)
        throw new Error(`${output} ${labels[index]} 像素面积异常: ${count}`);
    }
  if (
    exportBounds([elements[0]], 0).height <= 60 ||
    exportBounds(
      [
        {
          ...elements[3],
          points: [
            [-70, -40],
            [80, 60],
          ],
        },
      ],
      0,
    ).width !== 150
  )
    throw new Error('边界裁切');
  await exportToSVG(options);
  if ((await (await downloaded()).text()) !== svg)
    throw new Error('SVG 下载与复制不一致');
  if (await copySelectedToPNG(options)) throw new Error('剪贴板拒绝误报为成功');
  const readPixels = async (blob: Blob) => {
    const image = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    image.close();
    return new Uint32Array(
      context.getImageData(0, 0, canvas.width, canvas.height).data.buffer,
    );
  };
  const original = await readPixels(png);
  for (const [name, blob] of [
    ['剪贴板', clipboardPNG],
    ['回退下载', await downloaded()],
  ] as const) {
    if (!blob) throw new Error(`${name} 缺少 PNG`);
    const pixels = await readPixels(blob);
    const diff = pixels.reduce(
      (sum, value, index) => sum + Number(value !== original[index]),
      0,
    );
    if (pixels.length !== original.length || diff)
      throw new Error(`${name} PNG 差异 ${diff}/${original.length} 像素`);
  }
  const fractional = [{ ...elements[1], width: 80.25, height: 60.25 }];
  const snapshot = await snapshotCanvas(fractional, { padding: 20 });
  await exportToPNG({ ...options, elements: fractional });
  const exported = await createImageBitmap(await downloaded());
  if (snapshot.width !== exported.width || snapshot.height !== exported.height)
    throw new Error(
      `AI 截图 ${snapshot.width}×${snapshot.height}，PNG ${exported.width}×${exported.height}`,
    );
  exported.close();
  const scaled = await snapshotCanvas(fractional, { padding: 20, maxSize: 64 });
  if (scaled.width !== 64 || scaled.height > 64)
    throw new Error('截图超出尺寸限制');
  return results;
}
run()
  .then((results) => {
    window.results = results;
  })
  .catch((error) => {
    window.results = String(error);
  });
