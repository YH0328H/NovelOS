export function OnboardingGuide({
  hasProject,
  projectSelected,
}: {
  hasProject: boolean;
  projectSelected: boolean;
}) {
  const steps = [
    {
      num: 1,
      title: '创建作品与主分支',
      desc: '在作品库新建长篇作品，所有草稿、正史与记忆按作品/分支严格隔离。',
      href: '#/projects',
      action: hasProject ? '查看作品库' : '去创建作品',
      done: hasProject,
    },
    {
      num: 2,
      title: '配置本机或远程模型',
      desc: '在统一配置中心连接 Ollama 或兼容 Chat Completions 接口，测试连接并勾选授权。',
      href: '#/settings',
      action: '打开模型设置',
      done: false,
    },
    {
      num: 3,
      title: '构思蓝图与提交正史设定',
      desc: '用创意蓝图整理方向，建立人物/世界观/故事线，经审批中心提交为正式正史。',
      href: projectSelected ? '#/studio' : '#/projects',
      action: projectSelected ? '进入创作工作室' : '先打开作品',
      done: false,
    },
    {
      num: 4,
      title: '在三栏工作台撰写第一章',
      desc: '沉浸式编辑正文（Ctrl+S 保存）、查看 CIE 上下文快照并执行连贯性审阅定位。',
      href: projectSelected ? '#/writing' : '#/projects',
      action: projectSelected ? '打开写作工作台' : '先打开作品',
      done: false,
    },
  ];

  return (
    <section className="onboarding-guide" aria-label="新手创作引导">
      <div className="work-row">
        <h3>快速上手：四步开启长篇创作</h3>
        <span className="workbench-pill">本地优先 · 作者审批主权</span>
      </div>
      <ol className="onboarding-grid">
        {steps.map((step) => (
          <li key={step.num} className={`onboarding-card${step.done ? ' is-done' : ''}`}>
            <div className="work-row">
              <span className={`workbench-pill ${step.done ? 'ok' : ''}`}>
                {step.done ? `已完成 · 第 ${step.num} 步` : `第 ${step.num} 步`}
              </span>
              <strong>{step.title}</strong>
            </div>
            <p className="workbench-editor-footer">{step.desc}</p>
            <a href={step.href}>{step.action} →</a>
          </li>
        ))}
      </ol>
    </section>
  );
}
