use rayon::{ThreadPool, ThreadPoolBuilder};
use std::sync::OnceLock;

pub fn pool() -> &'static ThreadPool {
    static POOL: OnceLock<ThreadPool> = OnceLock::new();
    POOL.get_or_init(|| {
        ThreadPoolBuilder::new()
            .num_threads(thread_count())
            .thread_name(|index| format!("producer-market-{index}"))
            .build()
            .expect("producer market thread pool")
    })
}

fn thread_count() -> usize {
    if let Some(threads) = std::env::var("AHD_RUST_THREADS")
        .ok()
        .and_then(|value| value.parse::<usize>().ok())
        .filter(|&value| value > 0)
    {
        return threads.clamp(1, 16);
    }
    let available = std::thread::available_parallelism().map_or(1, |count| count.get());
    available
        .min(cgroup_cpus().unwrap_or(available))
        .clamp(1, 4)
}

#[cfg(target_os = "linux")]
fn cgroup_cpus() -> Option<usize> {
    use std::fs::read_to_string;

    if let Ok(limit) = read_to_string("/sys/fs/cgroup/cpu.max") {
        let mut fields = limit.split_whitespace();
        return quota_cpus(fields.next()?, fields.next()?);
    }
    let quota = read_to_string("/sys/fs/cgroup/cpu/cpu.cfs_quota_us").ok()?;
    let period = read_to_string("/sys/fs/cgroup/cpu/cpu.cfs_period_us").ok()?;
    quota_cpus(quota.trim(), period.trim())
}

#[cfg(target_os = "linux")]
fn quota_cpus(quota: &str, period: &str) -> Option<usize> {
    let quota = quota.parse::<usize>().ok()?;
    let period = period.parse::<usize>().ok()?;
    (quota > 0 && period > 0).then(|| quota.div_ceil(period))
}

#[cfg(not(target_os = "linux"))]
fn cgroup_cpus() -> Option<usize> {
    None
}
