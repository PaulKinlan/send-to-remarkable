import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { api, ApiError, type User } from "@/lib/api";

export interface Credentials {
  email: string;
  password: string;
}

export interface RegisterResult {
  message: string;
  requiresVerification: boolean;
  emailError?: boolean;
}

async function fetchUser(): Promise<User | null> {
  try {
    return await api<User>("/api/user");
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return null;
    throw err;
  }
}

export function useUser() {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const onError = (err: Error) =>
    toast({ title: "Error", description: err.message, variant: "destructive" });

  const { data: user, error, isLoading } = useQuery<User | null, Error>({
    queryKey: ["user"],
    queryFn: fetchUser,
    staleTime: Infinity,
    retry: false,
  });

  const loginMutation = useMutation<User, Error, Credentials>({
    mutationFn: (body) => api<User>("/api/login", { method: "POST", json: body }),
    onSuccess: (u) => {
      queryClient.setQueryData(["user"], u);
      toast({ title: "Welcome back", description: "Logged in successfully" });
    },
    onError,
  });

  const registerMutation = useMutation<RegisterResult, Error, Credentials>({
    mutationFn: (body) => api<RegisterResult>("/api/register", { method: "POST", json: body }),
    onSuccess: (result) =>
      toast({
        title: result.emailError ? "Account created" : "Check your inbox",
        description: result.message,
        variant: result.emailError ? "destructive" : "default",
      }),
    onError,
  });

  const resendMutation = useMutation<{ message: string }, Error, { email: string }>({
    mutationFn: (body) => api("/api/resend-verification", { method: "POST", json: body }),
    onSuccess: (result) => toast({ title: "Verification email", description: result.message }),
    onError,
  });

  const logoutMutation = useMutation<unknown, Error>({
    mutationFn: () => api("/api/logout", { method: "POST" }),
    onSuccess: () => {
      queryClient.setQueryData(["user"], null);
      queryClient.removeQueries({ queryKey: ["/api/devices"] });
      queryClient.removeQueries({ queryKey: ["/api/deliveries"] });
    },
    onError,
  });

  const deleteDeviceMutation = useMutation<unknown, Error, number>({
    mutationFn: (deviceId) => api(`/api/device/${deviceId}`, { method: "DELETE" }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/devices"] });
      toast({ title: "Device removed", description: "Its delivery address no longer accepts email." });
    },
    onError,
  });

  return {
    user,
    isLoading,
    error,
    login: loginMutation.mutateAsync,
    logout: logoutMutation.mutateAsync,
    register: registerMutation.mutateAsync,
    resendVerification: resendMutation.mutateAsync,
    deleteDevice: deleteDeviceMutation.mutateAsync,
  };
}
