"""滚动并发队列：worker 完成一个任务后立刻领取下一个，避免批次屏障。

用于网关 TTS 的逐分段渲染：不再按 5 条一批等待整批结束，而是保持固定并发，
谁先完成就补位。任务函数由调用方提供，结果按完成顺序回调。
"""

import queue
import threading


class QueueRunner:
    def __init__(self, items, worker, concurrency=4):
        self.items = list(items)
        self.worker = worker
        self.concurrency = max(1, int(concurrency or 1))

    def run(self, cancel_check=None, on_result=None):
        """执行任务队列。

        worker(item) 返回任意结果；异常会包装成 (item, False, error)。
        on_result(result) 在主线程按完成顺序调用，可安全更新状态。
        """
        tasks = queue.Queue()
        for item in self.items:
            tasks.put(item)

        results = queue.Queue()
        stop = threading.Event()

        def loop():
            while not stop.is_set():
                try:
                    item = tasks.get_nowait()
                except queue.Empty:
                    return
                if cancel_check and cancel_check():
                    stop.set()
                    return
                try:
                    result = self.worker(item)
                except Exception as e:  # noqa: BLE001
                    result = (item, False, str(e))
                results.put(result)
                tasks.task_done()

        threads = [threading.Thread(target=loop, daemon=True)
                   for _ in range(min(self.concurrency, len(self.items)))]
        for thread in threads:
            thread.start()

        while True:
            # 取消后立即返回，不等仍在 TTS 请求里的线程；
            # 这些线程是 daemon，会在请求返回后自行退出，结果由调用方丢弃。
            if stop.is_set() or (cancel_check and cancel_check()):
                stop.set()
                while True:
                    try:
                        result = results.get_nowait()
                    except queue.Empty:
                        break
                    if on_result:
                        on_result(result)
                break
            if not any(thread.is_alive() for thread in threads) and results.empty():
                break
            try:
                result = results.get(timeout=0.2)
            except queue.Empty:
                continue
            if on_result:
                on_result(result)

        for thread in threads:
            thread.join(timeout=0.05)
