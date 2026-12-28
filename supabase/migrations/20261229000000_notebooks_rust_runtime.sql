-- Allow the Rust notebook runtime.
alter table public.notebooks drop constraint if exists notebooks_runtime_check;
alter table public.notebooks add constraint notebooks_runtime_check check (runtime in ('matlab', 'cpp', 'python', 'rust'));
