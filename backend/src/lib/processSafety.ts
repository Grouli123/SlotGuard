/**
 * Общая защита процесса от падения из-за фоновых сбоев (чаще всего — long-polling ботов:
 * сетевые обрывы, невалидный токен, конфликт 409 при двойном запуске). Без этого необработанный
 * промис-реджект в фоновой задаче завершает весь процесс — а вместе с ним падает и Express API,
 * и все компоненты, которые от него зависят. Логируем и продолжаем работу; uncaughtException
 * считается более серьёзным сигналом (возможно повреждённое состояние), поэтому процесс
 * завершается — перезапуск в этом случае должен брать на себя супервизор (pm2, systemd, NSSM).
 */
export function installProcessSafetyNet(label: string): void {
  process.on("unhandledRejection", (reason) => {
    console.error(`[${label}] Unhandled rejection (процесс продолжает работу):`, reason);
  });

  process.on("uncaughtException", (err) => {
    console.error(`[${label}] Uncaught exception, завершаю процесс для перезапуска супервизором:`, err);
    process.exit(1);
  });
}
