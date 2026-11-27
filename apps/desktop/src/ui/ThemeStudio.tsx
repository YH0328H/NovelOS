import { useState } from 'react';
import { Check, Palette } from './icons';
import {
  readProseTheme,
  readStoredSkin,
  setProseTheme,
  setSkinPreference,
  THEME_SKINS,
  type ProseThemePreference,
  type SkinId,
} from './theme';

export function ThemeStudio({
  skin,
  onSelectSkin,
}: {
  skin?: SkinId;
  onSelectSkin?: (skin: SkinId) => void;
}) {
  const [localSkin, setLocalSkin] = useState<SkinId>(() => skin ?? readStoredSkin());
  const [prosePref, setProsePref] = useState<ProseThemePreference>(() => readProseTheme());
  const activeSkin = skin ?? localSkin;

  function chooseSkin(id: SkinId) {
    setSkinPreference(id);
    setLocalSkin(id);
    onSelectSkin?.(id);
  }

  return (
    <div className="theme-studio">
      <header className="theme-studio-head">
        <div className="work-row">
          <Palette size={16} strokeWidth={1.6} aria-hidden="true" />
          <h2 style={{ margin: 0, fontSize: 15.5, fontWeight: 600 }}>Theme Studio · 主题工作室</h2>
        </div>
        <p className="work-note" style={{ margin: '4px 0 0' }}>
          整合 3 套全维度桌面美学主题（色彩、材质肌理、排印节奏与动效曲线联动切换）。
        </p>
      </header>

      <div className="theme-skin-grid" role="radiogroup" aria-label="选择桌面皮肤">
        {THEME_SKINS.map((item) => {
          const selected = activeSkin === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="radio"
              aria-checked={selected}
              className={`theme-skin-card${selected ? ' is-selected' : ''}`}
              onClick={() => chooseSkin(item.id)}
            >
              <div
                className="theme-skin-preview"
                style={{ background: item.swatches.canvas }}
                aria-hidden="true"
              >
                <div
                  className="theme-skin-preview-rail"
                  style={{
                    background: item.swatches.panel,
                    borderInlineEnd: `1px solid ${item.swatches.ink}1a`,
                  }}
                >
                  <span style={{ background: item.swatches.accent }} />
                  <span style={{ background: `${item.swatches.ink}44` }} />
                  <span style={{ background: `${item.swatches.ink}30` }} />
                </div>
                <div className="theme-skin-preview-stage">
                  <div
                    className="theme-skin-preview-bar"
                    style={{ background: item.swatches.panel }}
                  >
                    <span style={{ background: item.swatches.ink }} />
                    <span style={{ background: item.swatches.accent }} />
                  </div>
                  <div
                    className="theme-skin-preview-sheet"
                    style={{ background: item.swatches.panel }}
                  >
                    <span style={{ background: item.swatches.ink, inlineSize: '52%' }} />
                    <span style={{ background: `${item.swatches.ink}55`, inlineSize: '86%' }} />
                    <span style={{ background: `${item.swatches.ink}40`, inlineSize: '72%' }} />
                  </div>
                </div>
              </div>
              <div className="theme-skin-meta">
                <div
                  className="work-row"
                  style={{ justifyContent: 'space-between', inlineSize: '100%' }}
                >
                  <strong>{item.name}</strong>
                  {selected ? (
                    <span className="theme-skin-check">
                      <Check size={12} strokeWidth={2.2} aria-hidden="true" />
                    </span>
                  ) : (
                    <span className="neural-stat-mono">
                      {item.scheme === 'dark' ? 'DARK' : 'LIGHT'}
                    </span>
                  )}
                </div>
                <span className="work-note">{item.subtitle}</span>
                <div className="theme-tag-row">
                  {item.tags.map((tag) => (
                    <span key={tag} className="theme-tag-chip">
                      {tag}
                    </span>
                  ))}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      <section className="story-history" style={{ display: 'grid', gap: 10 }}>
        <strong>写作正文区独立主题（data-theme-prose）</strong>
        <div className="spatial-segmented" role="radiogroup" aria-label="正文区独立主题">
          {(
            [
              ['inherit', '跟随当前皮肤'],
              ['light', '固定亮色纸面'],
              ['dark', '固定暗色护眼'],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={prosePref === value}
              aria-pressed={prosePref === value}
              onClick={() => {
                setProseTheme(value);
                setProsePref(value);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="work-note" style={{ margin: 0 }}>
          在深色驾驶舱下也可一键启用亮色纸面校稿，或在浅色皮肤下开启暗色专注写作区。
        </p>
      </section>
    </div>
  );
}
