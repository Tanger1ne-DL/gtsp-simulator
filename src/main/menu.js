'use strict';

const { app, dialog, Menu } = require('electron');

function buildMenu({ window, callbacks, logger, isPackaged }) {
  const focused = () => {
    const win = window();
    return win && !win.isDestroyed() ? win : undefined;
  };

  const template = [
    {
      label: '文件',
      submenu: [
        {
          label: '资源包管理',
          accelerator: 'CmdOrCtrl+Shift+P',
          click: () => callbacks.openPackManager(),
        },
        {
          label: '打开日志',
          click: () => callbacks.openLogs(),
        },
        {
          label: '打开数据目录',
          click: () => callbacks.openDataFolder(),
        },
        { type: 'separator' },
        {
          label: '退出',
          accelerator: 'Alt+F4',
          click: () => callbacks.quit(),
        },
      ],
    },
    {
      label: '视图',
      submenu: [
        {
          label: '刷新',
          accelerator: 'CmdOrCtrl+R',
          click: () => callbacks.reload(),
        },
        {
          label: '强制重新载入',
          accelerator: 'CmdOrCtrl+Shift+R',
          click: () => callbacks.reloadHard(),
        },
        { type: 'separator' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' },
        ...(isPackaged ? [] : [{ type: 'separator' }, { role: 'toggleDevTools', label: '开发者工具' }]),
      ],
    },
    {
      label: '资源包',
      submenu: [
        {
          label: '检查资源包更新',
          click: () => callbacks.checkPackUpdates(),
        },
        {
          label: '下载并安装更新',
          click: () => callbacks.openPackManager(),
        },
        {
          label: '导入本地资源包…',
          click: () => callbacks.importPack(),
        },
        {
          label: '回滚资源包',
          click: () => callbacks.rollbackPack(),
        },
      ],
    },
    {
      label: '帮助',
      submenu: [
        {
          label: '检查应用更新',
          click: () => callbacks.checkAppUpdates(),
        },
        {
          label: '关于 GTSP Simulator',
          click: async () => {
            const win = focused();
            const options = {
              type: 'info',
              title: '关于 GTSP Simulator',
              message: 'GTSP Simulator',
              detail: `版本 ${app.getVersion()}\n代码版 · 资源包独立分发\n\n非官方玩家工具；游戏内容版权归原权利方所有。`,
              buttons: ['确定'],
              noLink: true,
            };
            try {
              if (win) await dialog.showMessageBox(win, options);
              else await dialog.showMessageBox(options);
            } catch (err) {
              logger.warn(`[menu] about dialog failed: ${err.message}`);
            }
          },
        },
      ],
    },
  ];

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
  return menu;
}

module.exports = { buildMenu };
