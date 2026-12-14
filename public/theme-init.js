// 在页面加载前预设主题，避免闪烁（外置脚本以满足生产 CSP script-src 'self'）
(function () {
  try {
    var savedConfig = localStorage.getItem('app_config');
    if (savedConfig) {
      var config = JSON.parse(savedConfig);
      var theme = config.theme || 'system';

      if (theme === 'dark') {
        document.documentElement.classList.add('dark');
        document.documentElement.style.backgroundColor = '#070708';
      } else if (theme === 'light') {
        document.documentElement.classList.add('light');
        document.documentElement.style.backgroundColor = '#FFFFFF';
      } else {
        // 跟随系统
        var prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
        if (prefersDark) {
          document.documentElement.classList.add('dark');
          document.documentElement.style.backgroundColor = '#070708';
        } else {
          document.documentElement.classList.add('light');
          document.documentElement.style.backgroundColor = '#FFFFFF';
        }
      }
    }
  } catch (e) {
    console.error('Error applying theme early:', e);
  }
})();
