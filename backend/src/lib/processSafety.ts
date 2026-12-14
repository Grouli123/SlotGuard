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
    console.error(`[${label}] Unhandled rejection (процесс продолжает работу)`);
  });

  process.on("uncaughtException", (err) => {
    console.error(`[${label}] Uncaught exception, завершаю процесс для перезапуска супервизором`);
    process.exit(1);
  });
}

// Never serialize exceptions, headers, request bodies or arbitrary diagnostic arguments.
export function safeError(component:unknown,..._ignored:unknown[]){
 const known=["adminBot","clientBot","clientBotRunner","clientNotifications","maxApi","notify","telegramApi","telegramBot","vkApi","errorHandler","scheduler","bookingConversation","schedule","slotBooking"];
 console.error(typeof component==="string" && known.includes(component)?component+" failed":"Application error");
}
