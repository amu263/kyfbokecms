import express from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { marked } from 'marked';
import { dump as yamlDump, load as yamlLoad } from 'js-yaml';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = process.env.KYFBLOG_ROOT || path.resolve(__dirname, '..');
const BLOG_DIR = path.join(PROJECT_ROOT, 'src', 'content', 'blog');
const DATA_DIR = path.join(PROJECT_ROOT, 'src', 'data');
const PUBLIC_DIR = path.join(PROJECT_ROOT, 'public');
const GALLERY_DIR = path.join(PUBLIC_DIR, 'gallery');

const app = express();
app.use(express.json({ limit: '50mb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/gallery', express.static(GALLERY_DIR));

// ═══ 文章列表 ═══
app.get('/api/posts', async (_req, res) => {
  try {
    const files = await fs.readdir(BLOG_DIR);
    const posts = [];
    for (const f of files) {
      if (!f.endsWith('.md') && !f.endsWith('.mdx')) continue;
      const raw = await fs.readFile(path.join(BLOG_DIR, f), 'utf-8');
      const parsed = parseFrontmatter(raw);
      posts.push({
        file: f,
        slug: f.replace(/\.mdx?$/, ''),
        ...parsed.frontmatter,
        updatedAt: (await fs.stat(path.join(BLOG_DIR, f))).mtime.toISOString(),
      });
    }
    posts.sort((a, b) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime());
    res.json(posts);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ═══ 读取单篇文章 ═══
app.get('/api/posts/:slug', async (req, res) => {
  try {
    const file = await findPostFile(req.params.slug);
    if (!file) return res.status(404).json({ error: '文章不存在' });
    const raw = await fs.readFile(file, 'utf-8');
    const parsed = parseFrontmatter(raw);
    res.json({ file: path.basename(file), slug: req.params.slug, ...parsed });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ═══ 创建文章 ═══
app.post('/api/posts', async (req, res) => {
  try {
    const { title, slug: customSlug, date, summary, image, tags, draft, content } = req.body;
    const slug = customSlug || slugify(title || 'untitled');
    const filename = `${slug}.md`;
    const filePath = path.join(BLOG_DIR, filename);

    const exists = await fs.access(filePath).then(() => true).catch(() => false);
    if (exists) return res.status(409).json({ error: `文章 "${slug}" 已存在` });

    const fm = buildFrontmatter({ title: title || '无标题', date: date || new Date().toISOString().slice(0, 10), summary: summary || '', image: image || '', tags: tags || [], draft: draft ?? false });
    const md = `---\n${fm}---\n\n${content || '写点什么...'}\n`;
    await fs.writeFile(filePath, md, 'utf-8');
    res.json({ ok: true, slug, file: filename });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ═══ 更新文章 ═══
app.put('/api/posts/:slug', async (req, res) => {
  try {
    const file = await findPostFile(req.params.slug);
    if (!file) return res.status(404).json({ error: '文章不存在' });
    const { title, date, summary, image, tags, draft, content } = req.body;
    const fm = buildFrontmatter({ title, date, summary, image, tags, draft });
    const md = `---\n${fm}---\n\n${content || ''}\n`;
    await fs.writeFile(file, md, 'utf-8');
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ═══ 删除文章 ═══
app.delete('/api/posts/:slug', async (req, res) => {
  try {
    const file = await findPostFile(req.params.slug);
    if (!file) return res.status(404).json({ error: '文章不存在' });
    await fs.unlink(file);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ═══ 图库列表 ═══
app.get('/api/gallery', async (_req, res) => {
  try {
    await fs.mkdir(GALLERY_DIR, { recursive: true });
    const files = await fs.readdir(GALLERY_DIR);
    const images = files.filter(f => /\.(jpg|jpeg|png|webp|gif|avif)$/i.test(f));
    res.json(images.map(f => ({ name: f, url: `/gallery/${encodeURIComponent(f)}` })));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ═══ 上传图库图片 ═══
app.post('/api/gallery/upload', async (req, res) => {
  try {
    const { name, data } = req.body;
    if (!name || !data) return res.status(400).json({ error: '缺少文件名或数据' });
    const safeName = path.basename(name);
    const ext = path.extname(safeName).toLowerCase();
    if (!/\.(jpg|jpeg|png|webp|gif|avif)$/i.test(ext)) return res.status(400).json({ error: '不支持的格式' });
    const buf = Buffer.from(data, 'base64');
    const filePath = path.join(GALLERY_DIR, safeName);
    await fs.writeFile(filePath, buf);
    res.json({ ok: true, name: safeName });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ═══ 删除图库图片 ═══
app.delete('/api/gallery/:name', async (req, res) => {
  try {
    const safeName = path.basename(req.params.name);
    const filePath = path.join(GALLERY_DIR, safeName);
    const exists = await fs.access(filePath).then(() => true).catch(() => false);
    if (!exists) return res.status(404).json({ error: '文件不存在' });
    await fs.unlink(filePath);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ═══ 日记 / 时间线 / 作品 / 友链 — 通用 JSON 数据管理 ═══
const DATA_FILES = {
  diary:    path.join(DATA_DIR, 'diary.json'),
  timeline: path.join(DATA_DIR, 'timeline.json'),
  projects: path.join(DATA_DIR, 'projects.json'),
  friends:  path.join(DATA_DIR, 'friends.json'),
  site:     path.join(DATA_DIR, 'site.json'),
};

async function readDataFile(key) {
  const raw = await fs.readFile(DATA_FILES[key], 'utf-8');
  return JSON.parse(raw);
}
async function writeDataFile(key, data) {
  await fs.writeFile(DATA_FILES[key], JSON.stringify(data, null, 2) + '\n', 'utf-8');
}

// GET /api/data/:key  → 读取
app.get('/api/data/:key', async (req, res) => {
  try {
    if (!DATA_FILES[req.params.key]) return res.status(404).json({ error: '未知数据类型' });
    const data = await readDataFile(req.params.key);
    res.json(data);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// PUT /api/data/:key  → 全量写入
app.put('/api/data/:key', async (req, res) => {
  try {
    if (!DATA_FILES[req.params.key]) return res.status(404).json({ error: '未知数据类型' });
    await writeDataFile(req.params.key, req.body);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ═══ 站点访问计数 ═══
app.post('/api/site/ping', async (_req, res) => {
  try {
    const data = await readDataFile('site');
    data.visits = (data.visits || 0) + 1;
    await writeDataFile('site', data);
    res.json({ visits: data.visits });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ═══ Markdown 预览 ═══
app.post('/api/preview', (req, res) => {
  res.json({ html: marked.parse(req.body.markdown || '') });
});

// ═══ 工具函数 ═══
function parseFrontmatter(raw) {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return { frontmatter: {}, content: raw };
  try {
    const fm = yamlLoad(match[1]) || {};
    // yaml 解析会把 "2026-06-01" 转成 Date，统一转回字符串
    const fixed = {};
    for (const [k, v] of Object.entries(fm)) {
      fixed[k] = v instanceof Date ? v.toISOString().slice(0, 10) : v;
    }
    return { frontmatter: fixed, content: match[2].trim() };
  } catch {
    return { frontmatter: {}, content: raw };
  }
}

function buildFrontmatter(fields) {
  const fm = {};
  if (fields.title) fm.title = fields.title;
  if (fields.date) fm.date = fields.date;
  if (fields.summary) fm.summary = fields.summary;
  if (fields.image) fm.image = fields.image;
  if (fields.tags && fields.tags.length) fm.tags = fields.tags;
  if (fields.draft) fm.draft = true;
  return yamlDump(fm, { lineWidth: -1, noRefs: true });
}

async function findPostFile(slug) {
  for (const ext of ['.md', '.mdx']) {
    const p = path.join(BLOG_DIR, slug + ext);
    const exists = await fs.access(p).then(() => true).catch(() => false);
    if (exists) return p;
  }
  return null;
}

function slugify(text) {
  return text
    .toLowerCase()
    .replace(/[^\w\u4e00-\u9fff]+/g, '-')
    .replace(/^-|-$/g, '')
    || 'untitled';
}

const PORT = process.env.PORT || 3456;
app.listen(PORT, () => {
  console.log(`📝 空予风内容管理器 http://localhost:${PORT}`);
  console.log(`   文章目录: ${BLOG_DIR}`);
  console.log(`   数据目录: ${DATA_DIR}`);
  console.log(`   图库目录: ${GALLERY_DIR}`);
});
